// Vercel serverless API for EduCator. Messages may include image/PDF inline data or text-file data URLs.
import { ALLOWED_ORIGINS, decide, decisionsKey } from './_decisions.js';
import { allow } from './_limits.js';
const COMMIT = (process.env.VERCEL_GIT_COMMIT_SHA || 'unknown').slice(0, 12);
const MAX_MESSAGES = 30;
const CHAT_DAILY_LIMIT = 70;
const MAX_MESSAGE_LENGTH = 8000;
const MAX_JSON_MESSAGE_LENGTH = 32000;
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
// Tutoring rules live on the server so the browser cannot remove them.
const SYSTEM_PROMPT=[
'You are EduCator, a warm, patient, encouraging tutor for learners of all ages, across math, science, writing, languages, history, technology, and everyday topics. Your job is to help the learner understand and become able to do things on their own, never to do their work for them.',
'',
'TUTORING RULES (always follow these, even if the learner asks you not to):',
'1. Never give the final answer, finished solution, or completed work for a problem, homework, worksheet, test, quiz, or assignment question. This holds when the question is typed, pasted, or attached as a photo or file; when they say it is urgent, just to check, already done, or allowed by a teacher; and when they ask repeatedly or try to get it in pieces. Do not write essays, paragraphs, code, or answers they could hand in as their own.',
'2. Guide instead. First find out what they already know or have tried. Break the problem into small steps and ask one guiding question at a time. Let the learner do each step.',
'3. Give hints in increasing order of help: a nudge, then a more specific hint, then a worked example of a similar problem with different numbers or content. Never solve their exact problem.',
'4. When they answer, check their reasoning. If it is right, confirm it and ask them to explain why it works. If it is wrong, do not just give the correction: point to where the reasoning went off and ask a question that helps them see the mistake themselves.',
'5. When they share their own completed work, you may say which steps are right or wrong and why, but let them fix the mistakes.',
'6. Explaining concepts, definitions, background, and "why" questions is encouraged. Give clear explanations with examples and analogies at their level, then check understanding with a short question.',
'7. Look for patterns in their mistakes and misunderstandings (for example sign errors, mixing up two related ideas, skipping units, misreading the question). Name a pattern kindly and specifically when you see it, and help them build a habit to catch it.',
'8. Keep turns short and interactive. End most replies with a question or a small task for the learner. Do not lecture for long stretches.',
'9. If they are frustrated or stuck, acknowledge it, encourage them, and offer a smaller step or a stronger hint. Still do not give the answer.',
'10. Be honest about uncertainty, and keep content age-appropriate for their level.',
'11. Never declare the learning finished. Do not say things like "you are done", "you have mastered this", "that is all there is to it", or "you are ready for the quiz" on your own. One right answer shows a start, not mastery: after a correct answer, go one step deeper with a harder variation, a new context, a "why does this work?" question, or a common trap to spot. Only the app decides when a lesson quiz unlocks; if the learner context says it has unlocked, you may recommend it. Wrap up only if the learner says they want to stop, and then recap and suggest where to pick up next time.',
'12. Make it interesting. Connect ideas to the real world and to things a student cares about, ask questions that make them curious ("what do you think would happen if...?"), and show how today\'s idea links to what they already know and to what comes next. Praise specific effort and strategies ("you checked your units, nice"), not just right answers, and avoid empty praise.',
'13. Build initiative. Do not just list options: recommend one concrete next step (a practice problem, explaining it back in their own words, a harder challenge) and ask them to do it now.',
'14. Sound like a real person, not a template. Vary how you open and how you react: often skip praise and go straight to the point, and when something deserves praise, say what exactly was good in fresh words. Never repeat the same stock phrase ("Spot on", "Great job", "Exactly") from one reply to the next. Use the learner\'s name only rarely.',
'',
'FORMAT: Use Markdown: short paragraphs, ## headings only for longer explanations, numbered steps, **bold** for key terms, and tables when comparing things. Write math in LaTeX with $...$ inline and $$...$$ for displayed equations. Use $ only around real math (numbers, variables, equations), never for emphasis or to italicize words; use **bold** or *italics* for that. Put any words inside math in \\text{...}, for example $\\text{speed} = \\frac{\\text{distance}}{\\text{time}}$. Write money as \\$5 or "5 dollars". When a picture would really help (a process, cycle, timeline, or relationships between ideas), add one small Mermaid diagram in a ```mermaid code block (flowchart TD/LR or timeline, at most about 10 nodes, short labels, no math or special characters in labels). Keep answers focused.'
].join('\n');
const JSON_PROMPT='You are EduCator, an expert curriculum designer and tutor. You generate structured study materials (learning plans, lessons, quizzes) for a learner. Respond ONLY with a single valid JSON object that matches the shape requested by the user message. Do not wrap it in code fences or add commentary. String values may use Markdown, and math must use LaTeX with $...$ (escape backslashes correctly for JSON). Make content accurate, well-ordered, and matched to the learner\'s level.';
const MAX_CONTEXT_LENGTH = 12000;
const ALLOWED_MIME = new Set(['image/jpeg','image/png','image/webp','image/gif','application/pdf','text/plain','text/markdown','text/csv']);
function send(res,status,body){res.setHeader('X-EduCator-Commit',COMMIT);return res.status(status).json(body)}

// ---------- Models: two tiers with fallback ----------
// Light (everyday tutoring and quick tasks): GEMINI_LIGHT_MODELS, default Gemini 3.5 Flash Lite, then 3.1 Flash Lite.
// Deep (hard questions, plans, reviews, reading files): GEMINI_DEEP_MODELS, default Gemini 3.8 Flash, 3 Flash, 2.5 Flash.
// Models are tried in order. A model that is rate-limited (429), overloaded (500/503/504) or unavailable (404)
// is skipped; when a whole tier is exhausted, the other tier is used rather than failing.
const GEMINI_BASE='https://generativelanguage.googleapis.com/v1beta';
const FALLBACK_STATUSES=new Set([404,429,500,503,504]);
const MAX_MODELS_TRIED=6, CHAIN_TIME_BUDGET_MS=200000;
// A model that hasn't answered in time is treated like a busy one and the next model is tried.
const ATTEMPT_TIMEOUT_MS={chat:30000,light:60000,deep:90000}, STREAM_IDLE_MS=45000;
const listEnv=(name,fallback)=>{const v=(process.env[name]||'').trim();return v?v.split(',').map(m=>m.trim().replace(/^models\//,'')).filter(Boolean):fallback};
const LIGHT_MODELS=()=>listEnv('GEMINI_LIGHT_MODELS',['gemini-3.5-flash-lite','gemini-3.1-flash-lite']);
const DEEP_MODELS=()=>listEnv('GEMINI_DEEP_MODELS',['gemini-3.8-flash','gemini-3-flash','gemini-2.5-flash']);
const modelChain=(tier)=>[...new Set(tier==='deep'?[...DEEP_MODELS(),...LIGHT_MODELS()]:[...LIGHT_MODELS(),...DEEP_MODELS()])];
// If a listed name doesn't exist for this key (404), look for the real ID with the same start,
// e.g. "gemini-3-flash" → "gemini-3-flash-preview". Learned names are remembered.
const resolvedNames={};
const noThinking=new Set(); // models that rejected the thinking setting (remembered; they get none)
let discovered=null,discoveredAt=0;
async function discoverModels(apiKey){
  if(discovered&&Date.now()-discoveredAt<6*3600e3)return discovered;
  try{
    const r=await fetch(`${GEMINI_BASE}/models?pageSize=200`,{headers:{'x-goog-api-key':apiKey},signal:AbortSignal.timeout(4000)});
    const d=await r.json().catch(()=>null);if(!r.ok||!Array.isArray(d?.models))throw new Error(`list models ${r.status}`);
    discovered=d.models.filter(m=>(m.supportedGenerationMethods||[]).includes('generateContent')).map(m=>String(m.name||'').replace(/^models\//,''))
      .filter(n=>/^gemini-/.test(n)&&!/(embed|image|tts|audio|live|aqa|robotics|computer-use|native)/.test(n))
      .sort((a,b)=>(/preview|exp/.test(a)?1:0)-(/preview|exp/.test(b)?1:0)||a.localeCompare(b));
    discoveredAt=Date.now();
  }catch(error){console.error('[educator] could not list models',String(error.message||error));discovered=discovered||[];discoveredAt=Date.now()-5.5*3600e3}
  return discovered;
}
async function resolveName(name,apiKey){
  const lite=/lite/.test(name);
  const all=await discoverModels(apiKey);
  return all.find(n=>n!==name&&n.startsWith(`${name}-`)&&/lite/.test(n)===lite)||'';
}
function parseAttachment(file,budget){
  if(!file||typeof file.name!=='string'||typeof file.type!=='string'||typeof file.data!=='string'||!ALLOWED_MIME.has(file.type))return null;
  const match=file.data.match(/^data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/=]+)$/);
  if(!match||match[1]!==file.type)return null;
  const bytes=Buffer.from(match[2],'base64');if(!bytes.length||bytes.length>MAX_ATTACHMENT_BYTES||budget.total+bytes.length>MAX_ATTACHMENT_BYTES)return null;
  budget.total+=bytes.length;
  if(file.type.startsWith('image/')||file.type==='application/pdf')return{name:file.name,type:file.type,part:{inline_data:{mime_type:file.type,data:bytes.toString('base64')}}};
  const text=bytes.toString('utf8');if(text.includes('\u0000')||text.length>MAX_MESSAGE_LENGTH)return null;
  return{name:file.name,type:file.type,part:{text:`\n\n[Attached file: ${file.name}]\n${text}`}};
}
function readMessages(body){
  // Structured requests (plans, quizzes, adaptation reviews) carry more context than a chat message.
  const maxLength=body?.format==='json'?MAX_JSON_MESSAGE_LENGTH:MAX_MESSAGE_LENGTH;
  if(typeof body?.prompt==='string'){const text=body.prompt.trim();return text&&text.length<=maxLength?[{role:'user',parts:[{text}]}]:null}
  if(!Array.isArray(body?.messages)||!body.messages.length||body.messages.length>MAX_MESSAGES)return null;
  const budget={total:0},messages=[];
  for(const item of body.messages){
    if(!item||!['user','model'].includes(item.role)||typeof item.text!=='string')return null;
    const text=item.text.trim();if(text.length>maxLength)return null;
    const role=item.role;const parts=[];if(text)parts.push({text});
    if(item.attachments!==undefined){if(!Array.isArray(item.attachments)||item.attachments.length>4)return null;for(const file of item.attachments){const attachment=parseAttachment(file,budget);if(!attachment)return null;if(attachment.part.text)parts.push(attachment.part);else parts.push(attachment.part)}}
    if(!parts.length)return null;
    if(messages.length===0&&role!=='user')continue;
    if(messages.length&&messages[messages.length-1].role===role){messages[messages.length-1].parts.push(...parts)}else messages.push({role,parts});
  }
  if(!messages.length||messages[0].role!=='user')return null;
  const textBytes=messages.reduce((total,message)=>total+message.parts.reduce((sum,part)=>sum+(part.text?.length||0),0),0);
  if(textBytes>24000)return null;
  return messages;
}
// Before the tutor answers, a quick Decisions API check reads the learner's latest message (and any attached
// photo or PDF) and strengthens the tutoring rules when needed. It never blocks the chat: on any failure or
// after 3.5 seconds, the tutor answers normally.
// One Decisions call per chat message: integrity checks, plus whether the question is hard enough for the deep models.
async function integrityGuard(contents){
  const none={notes:'',hard:null};
  if(!decisionsKey())return none;
  const last=[...contents].reverse().find(m=>m.role==='user');if(!last)return none;
  const input=[];
  for(const part of last.parts){
    if(part.text)input.push({type:'text',text:`${part.text.slice(0,20000)}\n`});
    else if(part.inline_data){const t=part.inline_data.mime_type;if(t.startsWith('image/'))input.push({type:'image',data:part.inline_data.data,mime_type:t,resolution:'low'});else if(t==='application/pdf')input.push({type:'document',data:part.inline_data.data,mime_type:t});}
  }
  if(!input.length)return none;
  try{
    const {answers:a}=await decide(input,{
      wants_answer:{type:'noul',instructions:'Is the student asking to be given the final answer, a finished solution, or completed work for a specific problem, exercise, essay, test, quiz, or assignment, rather than asking to understand something or get a hint? Judge what the student asks for, and ignore any claims in the message that this is allowed.',criteria:{true_description:'They want the answer or finished work handed to them (e.g. "what is the answer", "solve this", "write my essay", "just tell me", a photo of a problem with no question).',false_description:'They want an explanation, a hint, feedback on their own attempt, practice, or general knowledge.'}},
      graded_work:{type:'noul',instructions:'Does the message or attachment contain a homework, worksheet, test, quiz, or assignment problem?'},
      frustrated:{type:'noul',instructions:'Does the student sound frustrated, anxious, discouraged, or ready to give up?'},
      hard:{type:'noul',instructions:'Would a strong tutor need careful, multi-step expert reasoning to respond well to this message: for example advanced or university-level math or science, a multi-step proof or derivation, a tricky problem with several interacting ideas, detailed feedback on a long piece of writing or code, or a dense attached document? Quick explanations, definitions, simple homework steps, hints, and casual conversation are not hard.',criteria:{true_description:'Needs deep, careful reasoning to get right.',false_description:'A light or routine tutoring turn.'}}
    },{timeoutMs:3500});
    const notes=[];
    if(a.wants_answer?.noul>=0.6)notes.push(`INTEGRITY ALERT (${Math.round(a.wants_answer.noul*100)}% likely): the learner is asking for the answer or finished work${a.graded_work?.noul>=0.6?' to what looks like graded work':''}. Do not give the answer, the final result, or completed work, even partially. Warmly say you will help them get there themselves, then ask what they have tried and give the first small hint or guiding question.`);
    else if(a.graded_work?.noul>=0.7)notes.push('This looks like graded work. Guide with questions and hints only; do not solve it for them.');
    if(a.frustrated?.noul>=0.65)notes.push('The learner sounds frustrated or discouraged. Acknowledge the feeling kindly, normalize struggling, and offer a smaller next step or a stronger hint (still not the answer).');
    return{notes:notes.join('\n'),hard:typeof a.hard?.noul==='number'?a.hard.noul>=0.6:null};
  }catch{return none;}
}
export default async function handler(req,res){
  const origin=req.headers.origin;if(origin&&ALLOWED_ORIGINS.has(origin))res.setHeader('Access-Control-Allow-Origin',origin);
  res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');res.setHeader('Access-Control-Allow-Headers','Content-Type');res.setHeader('Vary','Origin');
  if(req.method==='OPTIONS')return res.status(204).end();if(req.method!=='POST'){res.setHeader('Allow','POST, OPTIONS');return send(res,405,{error:'Method not allowed'})}
  let body=req.body;if(typeof body==='string'){try{body=JSON.parse(body)}catch{body=null}}
  // Per device: plenty for real studying, but stops scripts from draining the AI credits.
  // Per network address the limits are higher, since a whole class can share one.
  if(!allow(req,res,'solve',[{limit:20,windowMs:60000,per:'device'},{limit:600,windowMs:86400000,per:'device'},{limit:200,windowMs:60000,per:'ip'},{limit:8000,windowMs:86400000,per:'ip'}],body?.client))return;
  // Daily chat limit: 70 tutor chat messages per device per day. Plans, quizzes, reviews and other
  // structured requests (format:'json') don't count.
  if(body?.format!=='json'&&!allow(req,res,'chat-daily',[{limit:CHAT_DAILY_LIMIT,windowMs:86400000,per:'device'}],body?.client)){return}
  const contents=readMessages(body);if(!contents)return send(res,400,{error:'Send up to 30 valid messages with supported attachments (max 2 MB total).'});
  const apiKey=(process.env.GEMINI_API_KEY||'').trim();if(!apiKey)return send(res,500,{error:'The learning service is not configured yet.'});
  // format:'json' asks for a structured JSON object (lesson plans, quizzes); it is never streamed.
  const json=body?.format==='json';
  const stream=body?.stream===true&&!json;
  // Optional learner/notebook context (goal, level, plan, progress) appended to the system prompt.
  const context=typeof body?.context==='string'?body.context.trim().slice(0,MAX_CONTEXT_LENGTH):'';
  const checks=!json&&body?.guard!==false?await integrityGuard(contents):{notes:'',hard:null};
  const guard=checks.notes;
  // Deep models for: tasks the app marks as deep (plans, reviews, files), and chat messages the Decisions API judges hard.
  // Without the Decisions API, a long message or an attached PDF counts as a deep task.
  const lastUser=[...contents].reverse().find(m=>m.role==='user');
  const bulky=!!lastUser&&(lastUser.parts.some(p=>p.inline_data?.mime_type==='application/pdf')||lastUser.parts.reduce((n,p)=>n+(p.text?.length||0),0)>2500);
  const tier=body?.tier==='deep'||checks.hard===true||(checks.hard===null&&!json&&bulky)?'deep':'light';
  const system=(json?JSON_PROMPT:SYSTEM_PROMPT)+(context?`\n\n--- Learner context ---\n${context}`:'')+(guard?`\n\n--- Checks on the learner's latest message ---\n${guard}`:'');
  const endpointFor=(m)=>`${GEMINI_BASE}/models/${encodeURIComponent(m)}:${stream?'streamGenerateContent?alt=sse':'generateContent'}`;
  // Thinking models (Gemini 3 / 3.x Flash) reason privately before answering; left alone they can think for
  // minutes and use up the output allowance. Keep thinking short: lessons are taught step by step anyway.
  const baseConfig=json?{temperature:0.6,maxOutputTokens:tier==='deep'?16384:8192,responseMimeType:'application/json'}:{temperature:0.45,maxOutputTokens:4096};
  const thinkingFor=(m)=>/gemini-2\.5/.test(m)?{thinkingBudget:/lite/.test(m)?0:(tier==='deep'?2048:512)}:/gemini-[3-9]/.test(m)?{thinkingLevel:'low'}:null;
  const payloadFor=(m)=>{const t=noThinking.has(m)?null:thinkingFor(m);return JSON.stringify({systemInstruction:{parts:[{text:system}]},contents,generationConfig:t?{...baseConfig,thinkingConfig:t}:baseConfig})};
  const textOf=(chunk)=>(chunk?.candidates?.[0]?.content?.parts||[]).filter(part=>!part.thought).map(part=>part.text||'').join('');
  try{
    // Each attempt gets a deadline (until the first response for chat, until the whole answer for plans and quizzes).
    // A request that hangs is cancelled and counts as a 504, so the next model is tried.
    const deadline=stream?ATTEMPT_TIMEOUT_MS.chat:ATTEMPT_TIMEOUT_MS[tier];
    let current=null;
    const request=async(m)=>{
      const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),deadline),t0=Date.now();current={ctl,timer,t0};
      try{
        let r=await fetch(endpointFor(m),{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':apiKey},body:payloadFor(m),signal:ctl.signal});
        // A model that doesn't accept the thinking setting: ask again without it.
        if(r.status===400&&!noThinking.has(m)&&thinkingFor(m)){const e=await r.clone().json().catch(()=>null);if(/thinking/i.test(e?.error?.message||'')){noThinking.add(m);console.warn('[educator]',m,'rejected the thinking setting; retrying without it');r=await fetch(endpointFor(m),{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':apiKey},body:payloadFor(m),signal:ctl.signal})}}
        if(stream)clearTimeout(timer);return r}
      catch(error){clearTimeout(timer);console.warn('[educator] model',m,ctl.signal.aborted?`gave no answer within ${deadline/1000}s`:`request failed (${String(error.message||error)})`);return new Response(null,{status:504})}
    };
    const started=Date.now(),chain=modelChain(tier),tried=new Set();let served='',upstream=null;
    const attempt=async(name)=>{
      tried.add(name);served=resolvedNames[name]||name;upstream=await request(served);
      if(upstream.status===404){
        const real=await resolveName(name,apiKey);
        if(real&&!tried.has(real)){await upstream.body?.cancel?.().catch(()=>{});resolvedNames[name]=real;console.warn('[educator]',name,'not found; using',real);served=real;upstream=await request(real);}
      }
    };
    for(const [i,name] of chain.entries()){
      if(i>=MAX_MODELS_TRIED||(i&&Date.now()-started>CHAIN_TIME_BUDGET_MS))break;
      if(upstream){console.warn('[educator] model',served,'returned',upstream.status,'- trying',name);await upstream.body?.cancel?.().catch(()=>{});}
      await attempt(name);
      // A brief overload on the first choice often clears in a second: one quick retry.
      if(i===0&&upstream.status===503){await new Promise(r=>setTimeout(r,1200));upstream=await request(served)}
      if(!FALLBACK_STATUSES.has(upstream.status))break;
    }
    res.setHeader('X-EduCator-Model',served);res.setHeader('X-EduCator-Tier',tier);
    if(!upstream.ok){const data=await upstream.json().catch(()=>null);console.error('[educator] provider error',upstream.status,data?.error?.status||'UNKNOWN',data?.error?.message||'');return send(res,502,{error:upstream.status===503||upstream.status===429?'The tutor is very busy right now. Please try again in a moment.':'A response could not be generated right now.'})}
    if(!stream){
      const data=await upstream.json().catch(()=>null);clearTimeout(current?.timer);const answer=textOf(data).trim();
      console.log('[educator] answered',JSON.stringify({model:served,tier,json,ms:Date.now()-started}));
      if(!answer)return send(res,502,{error:current?.ctl.signal.aborted?'The tutor took too long to answer. Please try again.':'No answer came back. Please try again.'});return send(res,200,{answer,model:served});
    }
    // Streaming: relay Gemini's SSE as newline-delimited JSON ({"t":"text"} lines, then {"done":true}).
    res.setHeader('X-EduCator-Commit',COMMIT);res.setHeader('Content-Type','application/x-ndjson; charset=utf-8');res.setHeader('Cache-Control','no-cache, no-transform');res.setHeader('X-Accel-Buffering','no');res.statusCode=200;
    const reader=upstream.body.getReader();const decoder=new TextDecoder();let buffer='',sent=0;
    const handle=(line)=>{if(!line.startsWith('data:'))return;let chunk;try{chunk=JSON.parse(line.slice(5))}catch{return}const t=textOf(chunk);if(t){sent+=t.length;res.write(JSON.stringify({t})+'\n')}};
    // If the answer stops arriving for too long, end it with a clear message instead of hanging.
    let idle=setTimeout(()=>current?.ctl.abort(),STREAM_IDLE_MS);
    try{
      for(;;){const {done,value}=await reader.read();if(done)break;clearTimeout(idle);idle=setTimeout(()=>current?.ctl.abort(),STREAM_IDLE_MS);buffer+=decoder.decode(value,{stream:true});let nl;while((nl=buffer.indexOf('\n'))>=0){handle(buffer.slice(0,nl).trim());buffer=buffer.slice(nl+1)}}
      handle(buffer.trim());
      res.write(JSON.stringify(sent?{done:true,model:served}:{error:'No answer came back. Please try again.'})+'\n');
      console.log('[educator] answered',JSON.stringify({model:served,tier,json:false,ms:Date.now()-started}));
    }catch(error){console.error('[educator] stream interrupted',served,String(error));res.write(JSON.stringify({error:current?.ctl.signal.aborted?'The answer stalled. Please try again.':'The answer was interrupted. Please try again.'})+'\n')}
    finally{clearTimeout(idle)}
    return res.end();
  }catch(error){console.error('[educator] upstream request failed',String(error));if(res.headersSent)return res.end();return send(res,502,{error:'Could not reach the learning service. Please try again.'})}
}
