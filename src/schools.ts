import type {Config,QueryExecutor,School,SchoolRegistry,SchoolRuntime} from './types.js';
import {createIdentity} from './studentIdentity.js';
import {createCloud} from './cloud.js';
// One runtime (identity lookups + cloud RPCs) per configured school, each on that school's own database.
export function createSchoolRegistry({config,poolFor}:{config:Config;poolFor:(school:School)=>QueryExecutor}):SchoolRegistry{
  return registryFrom(config.schools.map(school=>{const pool=poolFor(school);return {school,identity:createIdentity({pool,config,school}),cloud:createCloud({pool,config})};}));
}
export function registryFrom(runtimes:SchoolRuntime[]):SchoolRegistry{
  const byProject=new Map(runtimes.map(runtime=>[runtime.school.project,runtime]));
  const byKey=new Map(runtimes.map(runtime=>[runtime.school.key,runtime]));
  return {
    all:()=>runtimes,
    byProject:project=>byProject.get(project)||null,
    // A session is valid only while its exact project + school pair is still configured.
    bySession:session=>{const runtime=byProject.get(session.project);return runtime&&runtime.school.schoolId===session.schoolId?runtime:null;},
    byKey:key=>typeof key==='string'?byKey.get(key)||null:null,
  };
}
