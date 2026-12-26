import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {notifySearch,changedUrls} from '../pipeline/indexnow.mjs'
const origin='https://remona8787.github.io'
const paths=['/','/about.html','/updates.html','/discover.html','/events-guide.html','/research-guide.html','/share.html']
const key='d3ed913824b986c083f80fb189e269cb'
test('only changed canonical URLs are announced',()=>{
  const previous={[origin+'/p/A/']:'v1',[origin+'/p/B/']:'v1',[origin+'/']:'old'}
  const current={[origin+'/p/A/']:'v2',[origin+'/p/C/']:'v1',[origin+'/']:'new','https://other.example/':'x'}
  assert.deepEqual(changedUrls(previous,current,false),[origin+'/',origin+'/p/A/',origin+'/p/B/',origin+'/p/C/'])
  assert.deepEqual(changedUrls(previous,current,true),[origin+'/'])
})
test('real protocol shape on onboarding, no duplicate notification, incremental and rejected changes',async()=>{
  const outDir=await mkdtemp(path.join(tmpdir(),'aol-indexnow-')); let rows=[['A','First']], posts=[], status=200
  const mock=async(url,options={})=>{
    if(url==='https://api.indexnow.org/indexnow'){
      assert.equal(options.method,'POST')
      const req=JSON.parse(options.body);assert.equal(req.host,'remona8787.github.io');assert.equal(req.key,key);assert.equal(req.keyLocation,origin+'/'+key+'.txt')
      posts.push(req.urlList);return new Response('',{status})
    }
    const p=new URL(url).pathname
    if(p==='/'+key+'.txt')return new Response(key)
    if(p==='/data/index.json')return Response.json({fields:['id','name'],rows})
    if(p==='/sitemap.xml')return new Response('<urlset>'+[...paths,'/p/',...rows.map(r=>'/p/'+r[0]+'/')].map(x=>'<url><loc>'+origin+x+'</loc></url>').join('')+'</urlset>')
    if(paths.includes(p))return new Response('<link rel="canonical" href="'+origin+p+'">')
    return new Response('',{status:404})
  }
  try {
    const go=()=>notifySearch({site:origin,outDir,fetch:mock})
    assert.equal((await go()).status,'accepted');assert.deepEqual(posts[0],paths.map(p=>origin+p))
    assert.equal((await go()).status,'unchanged');assert.equal(posts.length,1)
    rows=[['A','Changed'],['B','New']];status=429
    assert.equal((await go()).status,'rejected')
    status=200;assert.equal((await go()).status,'accepted');assert.deepEqual(posts[2],[origin+'/p/',origin+'/p/A/',origin+'/p/B/'])
    assert.equal((await go()).status,'unchanged')
    assert.equal(JSON.parse(await readFile(path.join(outDir,'indexnow.json'),'utf8')).status,'unchanged')
    assert.equal((await notifySearch({site:'https://other.example/',outDir,fetch:mock})).status,'skipped_noncanonical')
  } finally{await rm(outDir,{recursive:true,force:true})}
})

test('new city and event guides in the sitemap are announced once, and again when their content changes',async()=>{
  const outDir=await mkdtemp(path.join(tmpdir(),'aol-indexnow-')); let guides=[], body='a'; const posts=[]
  const mock=async(url,options={})=>{
    if(url==='https://api.indexnow.org/indexnow'){posts.push(JSON.parse(options.body).urlList);return new Response('',{status:200})}
    const p=new URL(url).pathname
    if(p==='/'+key+'.txt')return new Response(key)
    if(p==='/data/index.json')return Response.json({fields:['id','name'],rows:[['A','First']]})
    if(p==='/sitemap.xml')return new Response('<urlset>'+[...paths,...guides,'/p/','/p/A/'].map(x=>'<url><loc>'+origin+x+'</loc></url>').join('')+'</urlset>')
    if(guides.includes(p))return new Response(body)
    return new Response('<link rel="canonical" href="'+origin+p+'">')
  }
  try{
    const go=()=>notifySearch({site:origin,outDir,fetch:mock})
    await go(); guides=['/events/','/city/','/city/seoul/']
    await go(); assert.deepEqual(posts[1],['/city/','/city/seoul/','/events/'].map(p=>origin+p))
    assert.equal((await go()).status,'unchanged')
    body='b'; await go(); assert.equal(posts[2].length,3)
  } finally{await rm(outDir,{recursive:true,force:true})}
})
