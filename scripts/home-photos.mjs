// The photos the home page may show (editorial/home-photos.json). Only a person approves one: an entry counts when its
// status is "approved" and "approved_by" names the person. scripts/build.mjs writes the approved ones into
// assets/home-photos.js; the collector never writes this file, so a collect run cannot undo a decision.
//   node scripts/home-photos.mjs --data=<site-data dir>   adds new candidates as "pending" (never changes a decision)
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const root=path.resolve(import.meta.dirname,'..');
export const FILE=path.join(root,'editorial/home-photos.json');
export const STATUSES=['pending','approved','rejected'];
export const fileKey=src=>decodeURIComponent(new URL(src).pathname.split('/').pop()).replace(/ /g,'_');
export function checkHomePhotos(list){
 const problems=[],seen=new Set();
 if(!Array.isArray(list?.photos))return ['photos must be a list'];
 list.photos.forEach((x,i)=>{const at=`photos[${i}] ${x?.project||''}`;
  if(!x?.project||!x?.file)problems.push(at+': project and file are required');
  if(!STATUSES.includes(x?.status))problems.push(at+': status must be '+STATUSES.join(', '));
  if(x?.status==='approved'&&(!String(x.approved_by||'').trim()||!Number.isFinite(Date.parse(x.approved_at))))problems.push(at+': an approval needs approved_by and approved_at');
  if(x?.status==='approved'&&/claude|chatgpt|\bgpt\b|\bai\b|\bbot\b/i.test(x.approved_by||''))problems.push(at+': approved_by must be a person');
  const k=x?.project+'|'+x?.file;if(seen.has(k))problems.push(at+': listed twice');seen.add(k)});
 return problems}
export const approvedKeys=list=>list.photos.filter(x=>x.status==='approved').map(x=>x.project+'|'+x.file).sort();
/** Every photo home.json could put on the home page, once each, Korean ones first. */
export function candidates(home){
 const out=new Map(),known=home.projects||{},add=(id,img,where)=>{if(!id||!img?.src)return;const k=id+'|'+fileKey(img.src),p=known[id]||{};if(!out.has(k))out.set(k,{project:id,file:fileKey(img.src),name:p.name_ko||p.name_en||p.name_original||id,country:p.country_iso2||null,author:img.author||img.attribution||null,license:img.license||null,page:img.page||null,where:[]});const w=out.get(k).where;if(!w.includes(where))w.push(where)};
 for(const k of ['hero_pool','hero'])for(const x of home[k]||[])add(x.project,x.image,'hero');
 for(const [k,w] of [['kr_featured','featured'],['kr_programs','programs'],['recent','recent']])for(const id of home[k]||[])add(id,known[id]?.image,w);
 for(const id of home.world?.highlights||[])add(id,known[id]?.image,'world');
 for(const g of home.kr_regions||[])add(g.project,g.image,'region');
 return [...out.values()].sort((a,b)=>(b.country==='KR')-(a.country==='KR')||(a.project<b.project?-1:1))}
export async function readHomePhotos(file=FILE){const list=JSON.parse(await readFile(file,'utf8')),problems=checkHomePhotos(list);if(problems.length)throw Error('editorial/home-photos.json: '+problems.join('; '));return list}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const dir=process.argv.find(a=>a.startsWith('--data='))?.slice(7);if(!dir)throw Error('--data=<site-data directory> is required');
 const home=JSON.parse(await readFile(path.join(dir,'home.json'),'utf8')),list=await readHomePhotos().catch(e=>{if(e.code==='ENOENT')return {photos:[]};throw e});
 const have=new Set(list.photos.map(x=>x.project+'|'+x.file)),fresh=candidates(home).filter(x=>!have.has(x.project+'|'+x.file)).map(x=>({...x,status:'pending',approved_by:null,approved_at:null}));
 await writeFile(FILE,JSON.stringify({about:'사람이 승인한 홈 사진 목록. status를 approved로 바꾸고 approved_by(사람 이름)와 approved_at을 적으면 다음 배포부터 홈에 나옵니다. docs/HOME_PHOTOS.md',photos:[...list.photos,...fresh]},null,1)+'\n');
 console.log(`${fresh.length} new candidate(s), ${list.photos.length} kept`)}
