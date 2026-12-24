// First revision (2026-12-24): names, years, positions, links and counts say what the records say.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path');
const dir=path.join(__dirname,'../site-public-cleared/'),X=require(dir+'catalog.js'),L=require(dir+'i18n.js'),app=fs.readFileSync(dir+'app.js','utf8'),shell=fs.readFileSync(dir+'index.html','utf8');
test('a city the list does not know takes the Korean name of its record, and keeps its English one',()=>{
 const p={place_id:'AR-x',country_iso2:'KR',city:'Buyeo',city_ko:'부여군'};
 assert.equal(X.region(p).cityKey,'부여군');assert.equal(X.cityLabel('부여군','ko'),'부여군');assert.equal(X.cityLabel('부여군','en'),'Buyeo');
 assert.equal(X.cityKey('Seoul','서울특별시'),'서울');assert.equal(X.cityKey('Nowhere'),'Nowhere');
});
test('a year is called 설치 only when the record says so',()=>{
 const b=(o,t='light_art')=>X.yearBasis({project_type:t,...o});
 assert.equal(b({year_installed:2009}),'installed');assert.equal(b({year_installed:2009,year_exact:false}),null,'an index year without its meaning');
 assert.equal(b({year_installed:2009,year_exact:false,year_basis:'completed'}),'completed');assert.equal(b({year_operating_since:2009}),'since');assert.equal(b({year_installed:2009},'festival_program'),'started');assert.equal(b({}),null);
});
test('an approximate position is never a stated one; reference sites are never official',()=>{
 const p={latitude:1,longitude:2,location_precision:'approximate',coordinate_review_status:null};
 assert.equal(X.mappable(p),false);assert.equal(X.approxCoords(p),true);assert.equal(X.approxCoords({...p,location_precision:'city'}),false);
 for(const u of ['https://www.wikidata.org/wiki/Q1','https://ko.wikipedia.org/wiki/x','https://commons.wikimedia.org/x'])assert.equal(X.isReference(u),true);
 assert.equal(X.isReference('https://www.acc.go.kr/'),false);assert.equal(X.isReference('https://wikidata.org.example.com/'),false);
});
test('the menu has five entries, and no text promises a comparison of technology the data does not have',()=>{
 assert.match(app,/const navItems=\[\['cities',[^\]]+\],\['explore',[^\]]+\],\['map',[^\]]+\],\['calendar',[^\]]+\],\['data',[^\]]+\]\],/);
 assert.ok(!/기술 비교/.test(shell));for(const k of ['similar.sub','data.sub','home.researchSub'])assert.ok(!/기술|외피/.test(L.ko[k]),k);
});
test('home.json positions are not taken for exact ones',async()=>{
 const R=await import('../client/dataset-rows.mjs');const h=R.fromHome({schema:1,projects:{a:{id:'a',name_ko:'가',country_iso2:'KR',lat:35,lng:127,project_type:'light_art',wikidata:'Q1'}},kr_featured:['a']},{publicURL:'https://x.y'});
 assert.equal(h.places.length,1);assert.equal(X.mappable(h.places[0]),false);
});
