import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixture, school, otherSchool, studentA, studentB } from './fixtures.js';

const teacher = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const stranger = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const foreignStudent = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const batch = '11110000-1111-4111-8111-111111111111';
const sql = name => readFile(new URL('../sql/' + name, import.meta.url), 'utf8');

async function setup(t) {
  const f = await fixture();
  t.after(() => f.close());
  const { db } = f;
  await db.exec(`
    create schema auth;
    create table auth.users(id uuid primary key, raw_app_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
    grant usage on schema auth to anon, authenticated;
    insert into auth.users(id) values ('${teacher}'), ('${stranger}');
    create table public.users(id uuid primary key, school_id uuid not null references public.schools(id));
    insert into public.users values ('${teacher}', '${school}'), ('${stranger}', '${otherSchool}');
    create table public.student_section_enrollments (
      school_id uuid, student_id uuid, academic_year text, class text, section text, roll_number text, status text
    );
    create function public.section_roll_key(roll text) returns text language sql immutable as
      $$ select coalesce(nullif(ltrim(trim(roll),'0'),''), '0') $$;
    insert into public.students(id, school_id, admission_number, name)
      values ('${foreignStudent}', '${otherSchool}', '00125', 'Foreign student');
    insert into public.student_section_enrollments values
      ('${school}', '${studentA}', '2026-27', '6', 'A', '12', 'active'),
      ('${school}', '${studentA}', '2026-27', '6', 'B', '0123', 'active'),
      ('${school}', '${studentA}', '2025-26', '5', 'A', '10', 'active'),
      ('${school}', '${studentB}', '2026-27', '6', 'A', '13', 'active'),
      ('${school}', '${studentB}', '2026-27', '6', 'A', '999', 'left'),
      ('${otherSchool}', '${foreignStudent}', '2026-27', '6', 'A', '14', 'active');
  `);
  await db.exec(await sql('005_levelup_quiz.sql'));
  const migration = await sql('006_levelup_omr.sql');
  await db.exec(migration);
  await db.exec(migration);
  await db.query('insert into public.profiles (id, email) values ($1, $2), ($3, $4)', [teacher, 'teacher@example.test', stranger, 'other@example.test']);
  const quiz = (await db.query(`insert into public.quizzes
    (teacher_id, title, question_count, duration_minutes, access_code)
    values ($1, 'Paper test', 3, 15, 'OMR001') returning id`, [teacher])).rows[0].id;
  const ids = [];
  for (const text of ['Synthetic one?', 'Synthetic two?', 'Synthetic three?']) {
    const { rows: [question] } = await db.query(`insert into public.question_bank
      (teacher_id, type, syllabus_tag, question_text, option_a, option_b, option_c, option_d, correct_option)
      values ($1, 'MCQ', 'Test', $2, 'A', 'B', 'C', 'D', 'A') returning id`, [teacher, text]);
    await db.query('insert into public.quiz_questions (quiz_id, question_bank_id) values ($1, $2)', [quiz, question.id]);
    ids.push(question.id);
  }
  const as = async (user, query, params = []) => {
    await db.exec('set role authenticated');
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
    try {
      return (await db.query(query, params)).rows;
    } finally {
      await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false)");
    }
  };
  const assign = async (year = '2026-27', cls = '6', section = 'A') =>
    (await as(teacher, 'select (public.assign_omr_quiz($1, $2, $3, $4)).id', [quiz, year, cls, section]))[0].id;
  const assignment = await assign();
  const cfg = {
    template_name: '120q', roll_digits: 4, booklet_field: 'Booklet_Code',
    question_fields: {
      B: { q1: { question_id: ids[0] }, q2: { question_id: ids[1] }, q3: { question_id: ids[2] } },
      C: { q1: { question_id: ids[1], options: { A: 'B', B: 'A', C: 'C', D: 'D' } },
        q2: { question_id: ids[0] }, q3: { question_id: ids[2] } },
    },
    answer_key: Object.fromEntries(['B', 'C'].map(code => [code, {
      [ids[0]]: { correct_options: ['A', 'C'], selection_mode: 'all' },
      [ids[1]]: { correct_options: ['A', 'C'], selection_mode: 'any' },
      [ids[2]]: { correct_options: ['A'], selection_mode: 'all' },
    }])),
  };
  const save = (layout = cfg) => as(teacher, 'select public.save_quiz_omr_layout($1, $2) as layout', [quiz, JSON.stringify(layout)]);
  await save();
  const run = async (students, chosen = assignment, batchId = batch, user = teacher) =>
    (await as(user, 'select public.import_omr_batch_v2($1, $2, $3, $4) as receipt',
      [batchId, quiz, chosen, JSON.stringify(students)]))[0].receipt;
  return { db, quiz, ids, assignment, as, assign, cfg, save, run };
}
const sheet = (roll_number, booklet_code = 'B', answers = { q1: 'AC', q2: 'A', q3: '' }) =>
  ({ roll_number, booklet_code, answers });

test('OMR imports to LevelUp using the assigned roster and authoritative multi-option scoring', async t => {
  const f = await setup(t);
  const source = [sheet('0012'), sheet('0013', 'C', { q1: 'B', q2: 'A', q3: 'AB' })];
  assert.deepEqual(await f.run(source), { imported: 2, replayed: false, extra_answers: 0 });
  const rows = (await f.db.query('select student_id, score, max_score, total_questions, source, school_id from public.student_results order by student_id')).rows;
  assert.deepEqual(rows, [
    {student_id: studentA, score: 6, max_score: 9, total_questions: 3, source: 'omr', school_id: school},
    {student_id: studentB, score: 1, max_score: 9, total_questions: 3, source: 'omr', school_id: school},
  ]);
  const responses = (await f.db.query('select student_id, question_order, marks_assigned from public.student_responses order by student_id, question_order')).rows;
  assert.deepEqual(responses.map(r => r.marks_assigned), [3, 3, 0, 3, -1, -1]);
  assert.deepEqual(await f.as(teacher, 'update public.student_results set score = 0 returning id'), []);
  assert.deepEqual(await f.as(teacher, 'update public.student_responses set marks_assigned = 0 returning id'), []);
  await f.db.exec('set role technikh_sso_runtime');
  const history = (await f.db.query(
    "select student_sso_private.levelup_student_action($1, $2, 'history', '{}') as history", [school, studentA])).rows[0].history;
  assert.equal(history.regular[0].source, 'omr');
  assert.equal(history.regular[0].max_score, 9);
  assert.equal(history.regular.length, 1);
  const review = (await f.db.query("select student_sso_private.levelup_student_action($1, $2, 'review', $3) as review",
    [school, studentA, JSON.stringify({ quiz_id: f.quiz })])).rows[0].review;
  assert.equal(review.score, 6);
  assert.equal(review.source, 'omr');
  await f.db.exec('reset role');
  assert.deepEqual(await f.run(source), { imported: 2, replayed: true, extra_answers: 0 });
  await assert.rejects(f.run([sheet('0012')]), /different content/);
});

test('OMR rejects mismatched owners, assignments, rolls and layouts and preserves existing results', async t => {
  const f = await setup(t);
  for (const roll of ['14', '0010', '999', '0123', '9876']) await assert.rejects(f.run([sheet('0012'), sheet(roll)]), /not found in the assigned/);
  for (const roll of ['', '00012', 'AB12']) await assert.rejects(f.run([sheet(roll)]), /numeric roll number/);
  await assert.rejects(f.run([sheet('0012', '')]), /booklet code/);
  await assert.rejects(f.run([sheet('0012', 'B', { q1: 'A' })]), /mapped field/);
  await assert.rejects(f.run([sheet('0012')], stranger), /not assigned/);
  await assert.rejects(f.run([sheet('0012')], f.assignment, batch, stranger), /owner of the quiz/);
  assert.deepEqual(await f.as(stranger, 'select id from public.quiz_section_assignments'), []);
  await assert.rejects(f.as(teacher, 'update public.quiz_omr_layouts set points_correct = 99'), /permission denied/);
  assert.equal((await f.db.query('select count(*)::int n from public.omr_import_batches')).rows[0].n, 0);
  const b = await f.assign('2026-27', '6', 'B');
  const roster = await f.as(teacher, 'select * from public.omr_section_roster($1, $2)', [f.quiz, b]);
  assert.deepEqual(roster, [{ roll_number: '0123', student_name: 'Synthetic A' }]);
  await f.db.query(`insert into public.student_results
    (quiz_id, student_name, score, total_questions, school_id, student_id) values ($1, 'Existing', 1, 3, $2, $3)`,
    [f.quiz, school, studentA]);
  await assert.rejects(f.run([sheet('0123')], b), /already has a result/);
  await f.db.query('update public.quizzes set is_random = true where id = $1', [f.quiz]);
  await assert.rejects(f.save(), /fixed set/);
});

test('OMR honors changed keys, rejects wrong extra choices, and flags answers above the attempt limit', async t => {
  const f = await setup(t);
  const cfg = f.cfg;
  cfg.answer_key.B[f.ids[0]].selection_mode = 'any';
  cfg.attempt_sections = [{ first: 2, last: 3, limit: 1 }];
  cfg.points_skipped = -1;
  await f.save(cfg);
  await assert.rejects(f.run([{ ...sheet('0012'), layout_revision: '1970-01-01Z' }]), /layout changed/);
  const result = await f.run([sheet('0012', 'B', { q1: 'AC', q2: 'AB', q3: 'A' })]);
  assert.deepEqual(result, { imported: 1, replayed: false, extra_answers: 1 });
  const [row] = (await f.db.query('select score, max_score, response_snapshot from public.student_results')).rows;
  assert.equal(row.score, 2);
  assert.equal(row.max_score, 6);
  assert.deepEqual(row.response_snapshot.map(q => q.omr_outcome), ['correct', 'wrong', 'over_limit']);
  const newBatch = '22220000-2222-4222-8222-222222222222';
  await f.run([sheet('0013', 'B', { q1: '', q2: 'A', q3: '' })], f.assignment, newBatch);
  const [second] = (await f.db.query('select score, response_snapshot from public.student_results where student_id = $1', [studentB])).rows;
  assert.equal(second.score, 2);
  assert.deepEqual(second.response_snapshot.map(q => q.omr_outcome), ['skipped', 'correct', 'unrequired']);
});
