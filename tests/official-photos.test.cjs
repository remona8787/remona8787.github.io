// Photos copied from public tourism archives (site-public-cleared/assets/official): each one has an editorial record
// with its author, its source page and KOGL Type 1, the only type of these archives that allows a resized copy on
// a page open to commercial reuse.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const dir='site-public-cleared/assets/official',set=fs.readdirSync('editorial/decisions').map(f=>JSON.parse(fs.readFileSync('editorial/decisions/'+f))).filter(d=>d.action==='set_image'&&/\/assets\/official\//.test(d.src));
test('every official photo is credited and is KOGL Type 1',()=>{for(const f of fs.readdirSync(dir)){const d=set.find(x=>x.src.endsWith('/'+f));assert.ok(d,f+' has no set_image decision');assert.equal(d.license,'KOGL Type 1');assert.ok(d.author);assert.match(d.page,/^https:\/\/archive\.(visitbusan|visitseoul)\.net\//)}});
test('every record points to a file that is published',()=>{for(const d of set)assert.ok(fs.existsSync(dir+'/'+d.src.split('/').pop()),d.src)});
