// Makes class-8-comparing-quantities.sql: Maths questions for Class 8, Chapter 5, with 8 number variants each.
// Run from the repository root: node sql/seeds/make-class-8-comparing-quantities.mjs
// The answers are calculated here. test/question-picker.test.js calculates them again from the text of each question.
import {writeFile} from 'node:fs/promises';
const gcd=(a,b)=>b?gcd(b,a%b):a;
const num=n=>{const v=Math.round(n*100)/100;if(Math.abs(v-n)>1e-9)throw Error(`${n} has more than two decimals`);return v.toLocaleString('en-IN',{maximumFractionDigits:2});};
const rs=n=>'Rs '+num(n),simple=(a,b)=>`${a/gcd(a,b)} : ${b/gcd(a,b)}`;
const gap=(...answers)=>answers.map(n=>[num(n)]);
const row=(tag,cells)=>'  <tr>'+cells.map(c=>`<${tag}>${c}</${tag}>`).join('')+'</tr>';
const table=(head,...rows)=>['<table border="1">',row('th',head),...rows.map(r=>row('td',r)),'</table>'];
const TOPICS={ratio:'Ratio and proportion',compound:'Compound ratio',percent:'Percentages',change:'Percentage change',profit:'Profit and loss',discount:'Discount',tax:'Taxes'};
const all=[];
// wrong can have spare options: the first three different ones are used.
// rows: the numbers of each variant. make returns title, question and, per type: right + wrong (mcq), answer, template, explanation.
function add(key,subtopic,difficulty,type,rows,make){
  const family=`c8m5-${key}`;
  rows.forEach((values,i)=>{
    const {right,wrong,template,...q}=make(...values);
    const item={ref:rows.length>1?`${family}-v${i+1}`:family,family,class:'8',subject:'Mathematics',chapter:'5. Comparing Quantities using Proportion',
      topic:TOPICS[key.split('-')[0]],subtopic,difficulty,type,title:q.title,question:q.question};
    if(type==='mcq'){ // the right option moves through A to D
      item.options=[...new Set(wrong)].filter(x=>x!==right).slice(0,3);item.options.splice((i*3+key.length)%4,0,right);item.answer=item.options.indexOf(right);
      if(new Set(item.options).size!==4)throw Error(`${item.ref}: ${item.options}`);
    }else if(type!=='code')item.answer=q.answer;
    if(template)item.template=template.flat().join('\n');
    item.explanation=q.explanation;all.push(item);
  });
}

// Ratio and proportion
add('ratio-1','Simplest form',1,'mcq',[[45,60],[24,36],[35,56],[18,48],[40,64],[54,72],[28,63],[50,80]].map(([a,b])=>[a,b]),(a,b)=>{const g=gcd(a,b),x=a/g,y=b/g;
  return {title:`Write ${a} : ${b} in its simplest form`,question:`Which ratio is ${a} : ${b} in its simplest form?`,right:simple(a,b),wrong:[`${y} : ${x}`,`${2*x} : ${2*y}`,`${x} : ${y+1}`],
    explanation:`Divide both numbers by ${g}: ${a} : ${b} = ${x} : ${y}.`};});
add('ratio-2','Equal ratios',1,'fib',[[2,5],[3,4],[2,7],[3,8],[4,9],[5,6],[1,6],[4,7]],(a,b)=>({title:`Complete the juice recipe for ${a} : ${b}`,question:`Juice and water are mixed in the ratio ${a} : ${b}. Fill in the two missing cups of juice.`,
  answer:gap(2*a,3*a),explanation:`${2*b} cups of water is ${b} x 2, so the juice is ${a} x 2 = ${2*a}. ${3*b} cups is ${b} x 3, so the juice is ${a} x 3 = ${3*a}.`,
  template:['<h1>Juice recipe</h1>',table(['Water (cups)','Juice (cups)'],[b,a],[2*b,'[blank1]'],[3*b,'[blank2]'])]}));
add('ratio-3','Testing for proportion',2,'tf',[[4,6,10,15],[3,5,12,18],[6,8,9,12],[2,7,8,24],[5,9,20,36],[4,7,12,20],[8,12,14,21],[6,10,15,24]],(a,b,c,d)=>({title:`Are ${a}, ${b}, ${c} and ${d} in proportion?`,
  question:`The numbers ${a}, ${b}, ${c} and ${d} are in proportion.`,answer:a*d===b*c,
  explanation:`${a} x ${d} = ${a*d} and ${b} x ${c} = ${b*c}. The products are ${a*d===b*c?'equal, so they are':'not equal, so they are not'} in proportion.`}));
add('ratio-4','Unitary method',2,'fib',[[5,60,8],[4,60,7],[6,90,11],[3,54,8],[8,96,5],[7,84,12],[9,135,4],[12,240,5]],(n,cost,m)=>({title:`Price of ${m} pens when ${n} pens cost ${rs(cost)}`,
  question:`${n} pens cost ${rs(cost)}. Fill in the price of 1 pen and of ${m} pens.`,answer:gap(cost/n,cost/n*m),explanation:`1 pen costs ${cost} / ${n} = ${rs(cost/n)}, so ${m} pens cost ${m} x ${cost/n} = ${rs(cost/n*m)}.`,
  template:['<h1>Pen shop</h1>','<ul>','  <li>1 pen: Rs [blank1]</li>',`  <li>${n} pens: ${rs(cost)}</li>`,`  <li>${m} pens: Rs [blank2]</li>`,'</ul>']}));
add('ratio-5','Showing a ratio',3,'code',[[3,2],[4,3],[5,2],[3,1],[5,4],[2,5],[3,4],[5,3]],(a,b)=>({title:`Draw the ratio ${a} : ${b} as two bars`,
  question:`The blue bar is ${60*a}px wide. Add a green bar below it, so that the widths of blue and green are in the ratio ${a} : ${b}. Write the ratio under the bars.`,explanation:`${a} : ${b} = ${60*a} : ${60*b}, so the green bar is ${60*b}px wide.`,
  template:['<h1>Blue and green</h1>',`<div style="width: ${60*a}px; height: 40px; background: blue"></div>`,'<!-- Add the green bar here -->','','<!-- Write the ratio here -->']}));

// Compound ratio
add('compound-1','Finding a compound ratio',1,'mcq',[[2,3,4,5],[3,4,5,7],[1,2,3,5],[5,6,7,8],[2,5,3,7],[4,7,2,3],[3,8,5,4],[7,9,2,5]],(a,b,c,d)=>({title:`Find the compound ratio of ${a} : ${b} and ${c} : ${d}`,
  question:`What is the compound ratio of ${a} : ${b} and ${c} : ${d}?`,right:`${a*c} : ${b*d}`,wrong:[`${a+c} : ${b+d}`,`${a*d} : ${b*c}`,`${b*d} : ${a*c}`],
  explanation:`Multiply the first terms and the second terms: (${a} x ${c}) : (${b} x ${d}) = ${a*c} : ${b*d}.`}));
add('compound-2','Finding a compound ratio',2,'fib',[[3,4,8,9],[2,3,9,10],[5,6,3,10],[4,5,15,16],[7,8,4,21],[5,9,6,25],[3,7,14,15],[8,9,3,4]],(a,b,c,d)=>{const x=a*c,y=b*d,g=gcd(x,y);return {title:`Complete the steps for ${a} : ${b} and ${c} : ${d}`,
  question:`Fill in the steps to find the compound ratio of ${a} : ${b} and ${c} : ${d} in its simplest form.`,answer:gap(x,y,x/g,y/g),explanation:`${a} x ${c} = ${x} and ${b} x ${d} = ${y}. ${x} : ${y} = ${x/g} : ${y/g}.`,
  template:['<h1>Compound ratio</h1>','<ol>',`  <li>First terms: ${a} x ${c} = [blank1]</li>`,`  <li>Second terms: ${b} x ${d} = [blank2]</li>`,'  <li>Simplest form: [blank3] : [blank4]</li>','</ol>']};});
add('compound-3','Inverse ratios',2,'tf',[[3,5,5,3],[4,7,4,7],[2,9,9,2],[5,8,8,3],[6,7,7,6],[3,10,3,10],[8,5,5,8],[2,3,3,4]],(a,b,c,d)=>({title:`Compound ${a} : ${b} with ${c} : ${d}`,question:`The compound ratio of ${a} : ${b} and ${c} : ${d} is 1 : 1.`,answer:a*c===b*d,
  explanation:`(${a} x ${c}) : (${b} x ${d}) = ${a*c} : ${b*d}${simple(a*c,b*d)===`${a*c} : ${b*d}`?'':' = '+simple(a*c,b*d)}.`}));
add('compound-4','Finding an unknown term',3,'mcq',[[5,8,12,10],[3,4,10,9],[2,5,15,8],[7,6,9,14],[4,9,15,16],[5,6,8,15],[3,10,14,9],[6,7,21,20]],(a,b,x,d)=>{const r=simple(a*x,b*d),[m,n]=r.split(' : ');return {title:`Find x: ${a} : ${b} and x : ${d} give ${r}`,
  question:`The compound ratio of ${a} : ${b} and x : ${d} is ${r}. What is x?`,right:String(x),wrong:[x-2,x+3,x+6].map(String),explanation:`${a}x : ${b*d} = ${r}, so ${a}x = ${b*d} x ${m} / ${n} = ${a*x} and x = ${x}.`};});

// Percentages
add('percent-1','Fractions to percentages',1,'fib',[[1,4,2,5,3,4],[1,2,3,5,7,10],[1,5,3,10,13,20],[4,5,9,20,1,10],[3,20,7,25,1,2],[2,25,3,4,9,10],[11,20,1,4,6,25],[3,5,17,50,1,5]],(a,b,c,d,e,f)=>({title:`Turn ${a}/${b}, ${c}/${d} and ${e}/${f} into percentages`,
  question:`Fill in the percentage for each fraction: ${a}/${b}, ${c}/${d} and ${e}/${f}.`,answer:gap(a*100/b,c*100/d,e*100/f),explanation:`${a}/${b} = ${a*100/b}/100, ${c}/${d} = ${c*100/d}/100 and ${e}/${f} = ${e*100/f}/100.`,
  template:['<h1>Fractions and percentages</h1>',table(['Fraction','Percentage'],[`${a}/${b}`,'[blank1] %'],[`${c}/${d}`,'[blank2] %'],[`${e}/${f}`,'[blank3] %'])]}));
add('percent-2','Percentage of a quantity',1,'mcq',[[30,250],[15,80],[45,200],[12,150],[60,350],[35,120],[8,450],[75,160]],(p,n)=>({title:`Find ${p}% of ${n}`,question:`What is ${p}% of ${n}?`,right:num(p*n/100),wrong:[num(n-p),num(p*n/100+10),num(p*n/50),num(p*n/100+5)],explanation:`${p}/100 x ${n} = ${num(p*n/100)}.`}));
add('percent-3','One quantity as a percentage of another',1,'tf',[[15,60,20],[12,48,25],[18,90,20],[21,70,35],[9,36,25],[14,40,30],[27,60,45],[16,80,25]],(a,b,p)=>({title:`Is ${a} out of ${b} equal to ${p}%?`,question:`${a} out of ${b} is ${p}%.`,answer:a*100/b===p,explanation:`${a}/${b} = ${num(a*100/b)}%.`}));
add('percent-4','One quantity as a percentage of another',3,'fib',[[40,45,12],[50,40,18],[60,35,24],[80,25,36],[200,48,54],[120,30,48],[150,24,66],[25,36,11]],(n,p,bus)=>{const walk=n*p/100,cycle=n-walk-bus;return {title:`Complete the travel survey of ${n} students`,
  question:`${n} students come to school on foot, by bus or by cycle. Fill in the missing numbers.`,answer:gap(walk,bus*100/n,cycle*100/n),explanation:`${p}% of ${n} = ${walk}. ${bus}/${n} = ${bus*100/n}%. The other ${n} - ${walk} - ${bus} = ${cycle} students are ${cycle}/${n} = ${cycle*100/n}%.`,
  template:[`<h1>How ${n} students come to school</h1>`,table(['Travel','Students','Percentage'],['On foot','[blank1]',`${p} %`],['Bus',bus,'[blank2] %'],['Cycle',cycle,'[blank3] %'])]};});

// Percentage change
add('change-1','Percentage increase',2,'mcq',[[80,100],[50,60],[120,150],[200,230],[40,56],[250,300],[60,81],[150,165]],(a,b)=>{const p=(b-a)*100/a,wrong=[num(p+5),num(b-a),num(b*100/a),num(p-5)];return {title:`A ticket price rises from ${rs(a)} to ${rs(b)}`,
  question:`The price of a ticket rises from ${rs(a)} to ${rs(b)}. What is the percentage increase?`,right:`${num(p)}%`,wrong:wrong.map(x=>x+'%'),explanation:`The increase is ${rs(b-a)}, and ${b-a}/${a} = ${num(p)}%. It is compared with the old price.`};});
add('change-2','Percentage increase',2,'fib',[[12000,5],[8000,4],[25000,6],[40000,3],[15000,8],[60000,2],[9000,7],[32000,5]],(n,p)=>({title:`A town of ${num(n)} people grows by ${p}%`,question:`A town had ${num(n)} people. The population grew by ${p}%. Fill in the board.`,
  answer:gap(n*p/100,n+n*p/100),explanation:`${p}% of ${num(n)} = ${num(n*p/100)}, so the new population is ${num(n)} + ${num(n*p/100)} = ${num(n+n*p/100)}.`,
  template:['<h1>Our town</h1>',`<p>Last year: ${num(n)} people</p>`,'<p>Increase: [blank1] people</p>','<p>This year: [blank2] people</p>']}));
add('change-3','Two changes, one after the other',3,'tf',[[10,10],[25,20],[20,20],[100,50],[50,50],[60,37.5],[30,30],[300,75]],(u,d)=>{const up=100+u,end=up-up*d/100;return {title:`Up ${u}%, then down ${d}%`,question:`A price goes up by ${u}% and then down by ${d}%. It is back at the starting price.`,answer:end===100,
  explanation:`Rs 100 becomes ${rs(up)}, and ${d}% of ${up} is ${num(up*d/100)}, so the price is ${rs(end)}.`};});
add('change-4','Percentage decrease',2,'code',[[50,60,150,120,40,42],[80,100,200,180,60,63],[40,50,160,120,50,48],[25,30,120,90,80,84],[60,75,250,200,20,21],[90,99,140,105,50,54],[70,84,180,135,40,38],[45,54,200,150,60,66]],(a,b,c,d,e,f)=>{const say=(x,y)=>`${num(Math.abs(y-x)*100/x)}% ${y>x?'increase':'decrease'}`;
  return {title:`Add the percentage change: rice ${rs(a)} to ${rs(b)}, oil ${rs(c)} to ${rs(d)}, sugar ${rs(e)} to ${rs(f)}`,question:'Add a third column, Change, and write the percentage change for each row. Say if it is an increase or a decrease.',explanation:`Rice: ${say(a,b)}. Oil: ${say(c,d)}. Sugar: ${say(e,f)}.`,
  template:['<h1>Prices</h1>',table(['Item','Old price','New price'],['Rice',rs(a),rs(b)],['Oil',rs(c),rs(d)],['Sugar',rs(e),rs(f)])]};});
add('change-5','Finding the original amount',3,'fib',[[300,20],[400,15],[250,10],[500,30],[240,25],[160,5],[350,40],[600,12]],(old,p)=>{const now=old-old*p/100;return {title:`Find the old price: ${rs(now)} after a decrease of ${p}%`,question:`After a decrease of ${p}%, a book costs ${rs(now)}. Fill in the old price and the decrease.`,answer:gap(old,old-now),
  explanation:`${rs(now)} is ${100-p}% of the old price, so the old price is ${now} / ${100-p} x 100 = ${rs(old)}. The decrease is ${old} - ${now} = ${rs(old-now)}.`,
  template:['<h1>Book of the week</h1>','<p>Old price: <del>Rs [blank1]</del></p>','<p>You save: Rs [blank2]</p>',`<p>New price: <strong>${rs(now)}</strong></p>`]};});

// Profit and loss
add('profit-1','Profit percentage',1,'fib',[[400,460],[250,300],[500,540],[800,1000],[350,420],[600,690],[200,236],[1500,1650]],(cp,sp)=>({title:`A lamp bought for ${rs(cp)} and sold for ${rs(sp)}`,question:`A shopkeeper buys a lamp for ${rs(cp)} and sells it for ${rs(sp)}. Fill in the profit and the profit percentage.`,answer:gap(sp-cp,(sp-cp)*100/cp),
  explanation:`Profit = ${sp} - ${cp} = ${rs(sp-cp)}. Profit percentage = ${sp-cp}/${cp} x 100 = ${num((sp-cp)*100/cp)}%.`,
  template:['<h1>Lamp</h1>','<ul>',`  <li>Cost price: ${rs(cp)}</li>`,`  <li>Selling price: ${rs(sp)}</li>`,'  <li>Profit: Rs [blank1]</li>','  <li>Profit percentage: [blank2] %</li>','</ul>']}));
add('profit-2','Loss percentage',2,'mcq',[[250,225],[400,340],[150,120],[500,460],[800,600],[300,255],[640,560],[1200,1080]],(cp,sp)=>{const p=(cp-sp)*100/cp;return {title:`A toy bought for ${rs(cp)} and sold for ${rs(sp)}`,question:`A toy is bought for ${rs(cp)} and sold for ${rs(sp)}. What is the loss percentage?`,
  right:`${num(p)}%`,wrong:[`${num(p+2)}%`,`${num(100-p)}%`,...(cp-sp<100?[`${num(cp-sp)}%`]:[]),`${num(p+5)}%`],explanation:`Loss = ${rs(cp-sp)}, and ${cp-sp}/${cp} = ${num(p)}%.`};});
add('profit-3','Profit percentage',2,'tf',[[]],()=>({title:'What is the profit percentage compared with?',question:'Profit percentage is worked out on the selling price.',answer:false,explanation:'Profit and loss percentages are worked out on the cost price.'}));
add('profit-4','Finding the cost price',3,'mcq',[[600,15],[500,20],[800,25],[400,10],[1200,5],[750,12],[1500,30],[900,40]],(cp,p)=>{const sp=cp*(100+p)/100;return {title:`Find the cost price: sold for ${rs(sp)} at ${p}% profit`,question:`A chair is sold for ${rs(sp)} at a profit of ${p}%. What was the cost price?`,
  right:rs(cp),wrong:[rs(sp*(100-p)/100),rs(cp+40),rs(sp*(100+p)/100),rs(cp+25)],explanation:`${rs(sp)} is ${100+p}% of the cost price, so the cost price is ${num(sp)} / ${100+p} x 100 = ${rs(cp)}.`};});
add('profit-5','Profit percentage',3,'code',[[800,920],[1000,1250],[1500,1800],[2000,2100],[900,1080],[1200,1560],[2500,2875],[1600,2000]],(cp,sp)=>({title:`Build a profit card for a cycle: ${rs(cp)} to ${rs(sp)}`,
  question:`A cycle is bought for ${rs(cp)} and sold for ${rs(sp)}. Make a card with a heading, a list of the cost price, selling price, profit and profit percentage, and green text for the profit.`,explanation:`Profit = ${sp} - ${cp} = ${rs(sp-cp)}, and ${sp-cp}/${cp} = ${num((sp-cp)*100/cp)}%.`,
  template:['<h1>Cycle</h1>','<ul>',`  <li>Cost price: ${rs(cp)}</li>`,'  <!-- Add the other lines here -->','</ul>']}));

// Discount
add('discount-1','Finding the sale price',1,'fib',[[500,10],[800,15],[1200,25],[650,20],[900,30],[450,40],[1500,12],[2400,5]],(mp,p)=>({title:`A shirt of ${rs(mp)} with a discount of ${p}%`,question:`A shirt has a marked price of ${rs(mp)} and a discount of ${p}%. Fill in the discount and the sale price.`,answer:gap(mp*p/100,mp-mp*p/100),
  explanation:`${p}% of ${num(mp)} = ${rs(mp*p/100)}, so the sale price is ${mp} - ${mp*p/100} = ${rs(mp-mp*p/100)}.`,
  template:['<h1>Shirt</h1>',`<p>Marked price: <del>${rs(mp)}</del></p>`,'<p>Discount: Rs [blank1]</p>','<p>Sale price: <strong>Rs [blank2]</strong></p>']}));
add('discount-2','Discount percentage',2,'mcq',[[1200,1020],[800,720],[1500,1200],[2000,1900],[600,450],[900,792],[1600,1120],[2500,2050]],(mp,sp)=>{const p=(mp-sp)*100/mp;return {title:`A fan of ${rs(mp)} is sold for ${rs(sp)}`,question:`A fan with a marked price of ${rs(mp)} is sold for ${rs(sp)}. What is the discount percentage?`,
  right:`${num(p)}%`,wrong:[`${num(p-3)}%`,`${num(p+3)}%`,`${num(100-p)}%`],explanation:`The discount is ${rs(mp-sp)}, and ${mp-sp}/${mp} = ${num(p)}%.`};});
add('discount-3','Two discounts, one after the other',3,'tf',[[20,10,30],[40,10,46],[50,20,70],[60,50,80],[10,10,20],[30,10,37],[40,25,55],[30,20,50]],(a,b,c)=>{const end=(100-a)*(100-b)/100;return {title:`Is ${a}% and then ${b}% the same as ${c}%?`,question:`A discount of ${a}% and then a discount of ${b}% is the same as one discount of ${c}%.`,answer:100-end===c,
  explanation:`Rs 100 becomes ${rs(100-a)} and then ${rs(end)}, so it is one discount of ${num(100-end)}%.`};});
add('discount-4','Finding the sale price',2,'code',[[900,20],[1500,10],[2000,35],[1200,15],[700,30],[3000,25],[1800,5],[2500,40]],(mp,p)=>({title:`Make a sale tag for a watch: ${rs(mp)}, ${p}% off`,question:`A watch has a marked price of ${rs(mp)} and a discount of ${p}%. Show the old price crossed out with <del>, the discount, and the sale price in bold with <strong>.`,
  explanation:`${p}% of ${num(mp)} = ${rs(mp*p/100)}, so the sale price is ${rs(mp-mp*p/100)}.`,template:['<h1>Watch</h1>',`<p>Marked price: ${rs(mp)}</p>`,'<!-- Cross out the old price, then add the discount and the sale price -->']}));
add('discount-5','Finding the marked price',3,'fib',[[800,25],[500,20],[1000,15],[1200,30],[750,40],[1500,10],[640,5],[2000,35]],(mp,p)=>{const pay=mp-mp*p/100;return {title:`Find the marked price: ${rs(pay)} after ${p}% off`,question:`After a discount of ${p}%, a bag costs ${rs(pay)}. Fill in the marked price and the discount.`,answer:gap(mp,mp-pay),
  explanation:`${rs(pay)} is ${100-p}% of the marked price, so the marked price is ${pay} / ${100-p} x 100 = ${rs(mp)}. The discount is ${mp} - ${pay} = ${rs(mp-pay)}.`,
  template:['<h1>School bag</h1>',table(['Marked price',`Discount (${p} %)`,'You pay'],['Rs [blank1]','Rs [blank2]',rs(pay)])]};});

// Taxes
add('tax-1','GST on a bill',2,'fib',[['Notebooks',300,12],['Pens',400,18],['A lunch box',250,12],['A water bottle',600,5],['Shoes',1500,18],['A bag',800,12],['A calculator',950,18],['Paint',350,28]],(item,n,p)=>({title:`Complete the bill: ${item.toLowerCase()} for ${rs(n)} with ${p}% GST`,
  question:`${item}: ${rs(n)}. The GST is ${p}%. Fill in the GST and the total.`,answer:gap(n*p/100,n+n*p/100),explanation:`${p}% of ${n} = ${rs(n*p/100)}, so the total is ${n} + ${n*p/100} = ${rs(n+n*p/100)}.`,
  template:['<h1>Bill</h1>',table(['Item','Amount'],[item,rs(n)],[`GST (${p} %)`,'Rs [blank1]'],['Total','Rs [blank2]'])]}));
add('tax-2','Finding the price before tax',2,'mcq',[[800,5],[500,12],[1000,18],[600,5],[250,28],[1500,12],[2000,5],[400,18]],(n,p)=>{const t=n*(100+p)/100;return {title:`Find the price before ${p}% tax: bill of ${rs(t)}`,question:`A bill of ${rs(t)} includes ${p}% tax. What was the price before tax?`,
  right:rs(n),wrong:[rs(t*(100-p)/100),rs(n+15),rs(t*(100+p)/100),rs(n+10)],explanation:`${rs(t)} is ${100+p}% of the price, so the price is ${num(t)} / ${100+p} x 100 = ${rs(n)}.`};});
add('tax-3','Tax after a discount',1,'tf',[[]],()=>({title:'Discount first, then GST',question:'When a shop gives a discount on the bill, the GST is worked out on the price after the discount.',answer:true,explanation:'The tax is on the price the customer really pays for the goods.'}));
add('tax-4','Tax after a discount',3,'fib',[[2000,10,18],[1000,20,5],[5000,10,12],[3000,15,18],[1500,20,18],[4000,25,5],[2500,12,18],[8000,30,12]],(mp,d,g)=>{const net=mp-mp*d/100,tax=net*g/100;return {title:`A table of ${rs(mp)}: ${d}% discount, then ${g}% GST`,
  question:`A table has a marked price of ${rs(mp)}. The shop gives a discount of ${d}% and then adds ${g}% GST. Fill in the bill.`,answer:gap(net,tax,net+tax),explanation:`${d}% of ${num(mp)} = ${num(mp*d/100)}, so the price is ${rs(net)}. ${g}% of ${num(net)} = ${rs(tax)}. The total is ${num(net)} + ${num(tax)} = ${rs(net+tax)}.`,
  template:['<h1>Bill for one table</h1>',table(['Line','Amount'],['Marked price',rs(mp)],[`After ${d} % discount`,'Rs [blank1]'],[`GST (${g} %)`,'Rs [blank2]'],['Total','Rs [blank3]'])]};});

const body=all.map(q=>'  '+JSON.stringify(q)).join(',\n');if(body.includes('$questions$'))throw Error('quote');
await writeFile(new URL('./class-8-comparing-quantities.sql',import.meta.url),`-- Made by make-class-8-comparing-quantities.mjs. Do not edit: change the script and run it again.
-- ${all.length} Maths questions for the HTML Studio question picker (apply 018 first): Class 8, Chapter 5
-- "Comparing Quantities using Proportion", ${new Set(all.map(q=>q.family)).size} questions, most with 8 number variants.
-- Not a migration: run it by hand, only where the questions are wanted. Safe to run twice.
-- It works by itself when the project has one school. With more schools, put the school's id in the marked line.
do $seed$
declare
  v_school uuid := null; -- <- school id, only needed with more than one school
begin
  if v_school is null then
    if (select count(*) from public.schools)<>1 then raise exception 'Put the school id in this file first.'; end if;
    select id into v_school from public.schools;
  end if;
  perform student_sso_private.import_studio_questions(v_school,$questions$[
${body}
]$questions$::jsonb);
end $seed$;
`);
console.log(all.length,'questions');
