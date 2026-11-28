const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
function resolver(mock) {
 const start=source.indexOf('const ensureCategoryPath = async (categoryKind, path, baseParentId = \'\') => {');
 assert.notEqual(start,-1);
 const end=source.indexOf('\n          };',start);
 assert.notEqual(end,-1);
 const snippet=source.slice(start,end+13);
 const factory=new Function('slugify','esdsUniqueName','esdsUniqueId','let destinationCategoryId = null;\n'+snippet+'\nreturn ensureCategoryPath;');
 return factory.call(mock,x=>String(x).toLowerCase().replace(/[^a-z0-9]+/g,'-'),(base,names)=>names.includes(base)?base+' (2)':base,(base,ids)=>base+'-'+ids.length);
}
function studio(){return {plugin:{userData:{categories:{palettes:[]}}},getCategories(k){return this.plugin.userData.categories[k].slice();},ensureCategory:async(k,p)=>p};}
test('root destination does not reuse a nested category with the same label',async()=>{
 const m=studio();m.plugin.userData.categories.palettes=[{id:'child',name:'Collection',parentId:'parent'},{id:'parent',name:'Old root',parentId:''}];
 const n=await resolver(m)('palettes','Collection');const node=m.plugin.userData.categories.palettes.find(x=>x.id===n.id);
 assert.ok(node);assert.equal(node.parentId||'','');assert.notEqual(node.id,'child');
});
test('same leaf names in separate branches are disambiguated',async()=>{
 const m=studio(),resolve=resolver(m);await resolve('palettes','Branch A/Shared');await resolve('palettes','Branch B/Shared');
 const cats=m.plugin.userData.categories.palettes,a=cats.find(x=>x.name==='Branch A'),b=cats.find(x=>x.name==='Branch B');
 assert.ok(a&&b);assert.ok(cats.find(x=>x.parentId===a.id&&x.name==='Shared'));assert.ok(cats.find(x=>x.parentId===b.id&&x.name==='Shared'));
});
test('persisted verification checks full path and item ID',()=>{
 assert.match(source,/target\.categoryPath \|\| target\.category/);assert.match(source,/String\(item\.id \|\| ''\) === target\.id/);assert.match(source,/\(cat\.parentId \|\| ''\) === \(parentId \|\| ''\)/);
});

test('empty ZIP destination stages a default root category without saving it separately',async()=>{
 const m=studio();
 m.ensureCategory=async()=>{throw new Error('Persistent category helper must not be used by ZIP import');};
 const fallback=await resolver(m)('palettes','');
 assert.equal(fallback.name,'Мои палитры');
 assert.equal(m.plugin.userData.categories.palettes.length,1);
 assert.equal(m.plugin.userData.categories.palettes[0].id,fallback.id);
});

test('ZIP nested folders are created under the selected existing category ID',async()=>{
 const m=studio();m.plugin.userData.categories.palettes=[{id:'destination',name:'Chosen destination',parentId:''}];
 const resolve=resolver(m);const leaf=await resolve('palettes','Nested/Leaf','destination');
 const cats=m.plugin.userData.categories.palettes;
 assert.equal(cats.find(x=>x.name==='Nested').parentId,'destination');
 assert.equal(cats.find(x=>x.name==='Leaf').parentId,cats.find(x=>x.name==='Nested').id);
 assert.equal(leaf.name,'Leaf');assert.equal(leaf.id,cats.find(x=>x.name==='Leaf').id);
});
test('existing category chooser preserves ID and full path for ZIP import',()=>{
 assert.match(source,/this\.selected = match \? match\.id : ''/);
 assert.match(source,/categoryId: selectedCategory\.id, id: selectedCategory\.id/);
 assert.match(source,/destinationCategoryId = choice\.categoryId \|\| null/);
 assert.match(source,/targetSpec = kind === 'background'/);
 assert.match(source,/targetSpec\.directId\s*\?\s*this\.getCategoryById\(categoryKindOf\(kind\), targetSpec\.directId\)/);
  assert.match(source,/destinationCategoryId\s*\?\s*\{\s*directId: destinationCategoryId, path: destinationPath, parentId: '' \}/);
});
test('ZIP background replacement is included in persistence verification',()=>{
 assert.match(source,/verificationTargets\.push\(\{kind,id:String\(replacement\.id\),name:String\(replacement\.name\|\|replacement\.label\|\|oldName\),category:target\.name,categoryId:target\.id,categoryPath:categoryPath\.join\('\/'\)\}\)/);
});

test('ZIP item verification requires exact categoryId',()=>{
 assert.match(source,/String\(entry\.categoryId \|\| ''\) === String\(target\.id\)/);
 assert.match(source,/String\(item\.categoryId \|\| ''\) === String\(target\.categoryId \|\| ''\)/);
});
test('ZIP import refreshes plugin data before taking rollback snapshot',()=>{
 assert.match(source,/if \(!\(await this\.plugin\.refreshLibraryFromDisk\(\)\)\) return;[\s\S]{0,300}const before = clone\(this\.plugin\.userData\)/);
});

test('ZIP backgrounds use their own category tree rather than palette category IDs',()=>{
 assert.match(source,/kind === 'background'\s*\? \{ path: item\.category \? \[destinationPath, item\.category\].filter\(Boolean\).join\('\/'\) : destinationPath, parentId: '' \}/);
});

function crc32(data) {
  let crc=-1;
  for(const byte of data){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^(crc&1?0xedb88320:0);}
  return (crc^-1)>>>0;
}
function makeStoredZip(name, text, overrides={}) {
  const nameBytes=new TextEncoder().encode(name);
  const data=new TextEncoder().encode(text);
  const crc=overrides.crc===undefined?crc32(data):overrides.crc;
  const flags=overrides.flags||0, method=overrides.method===undefined?0:overrides.method;
  const local=new Uint8Array(30+nameBytes.length+data.length), lv=new DataView(local.buffer);
  lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,flags,true);lv.setUint16(8,method,true);
  lv.setUint32(14,crc,true);lv.setUint32(18,data.length,true);lv.setUint32(22,data.length,true);
  lv.setUint16(26,nameBytes.length,true);local.set(nameBytes,30);local.set(data,30+nameBytes.length);
  const central=new Uint8Array(46+nameBytes.length),cv=new DataView(central.buffer);
  cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,flags,true);
  cv.setUint16(10,method,true);cv.setUint32(16,crc,true);cv.setUint32(20,data.length,true);cv.setUint32(24,data.length,true);
  cv.setUint16(28,nameBytes.length,true);central.set(nameBytes,46);
  const end=new Uint8Array(22),ev=new DataView(end.buffer);
  ev.setUint32(0,0x06054b50,true);ev.setUint16(8,1,true);ev.setUint16(10,1,true);
  ev.setUint32(12,central.length,true);ev.setUint32(16,local.length,true);
  const joined=new Uint8Array(local.length+central.length+end.length);
  joined.set(local);joined.set(central,local.length);joined.set(end,local.length+central.length);
  if(overrides.zip64){
    const endView=new DataView(joined.buffer);
    endView.setUint16(local.length+central.length+8,0xffff,true);
    endView.setUint16(local.length+central.length+10,0xffff,true);
  }
  if(overrides.disk){new DataView(joined.buffer).setUint16(local.length+central.length+4,1,true);}
  return joined.buffer;
}
function extractZipParser() {
  const start=source.indexOf('async readPaletteZipEntries(buffer, options = {}) {');
  assert.notEqual(start,-1);
  const end=source.indexOf('async pickPaletteZip',start);
  assert.notEqual(end,-1);
  const method=source.slice(start,end).trim();
  return new Function('return ({'+method+'}).readPaletteZipEntries')();
}
function parserContext() {
  const context={};
  context.readPaletteZipEntries=extractZipParser().bind(context);
  return context;
}

test('ZIP parser accepts stored JSON, keeps UTF-8 folder paths and verifies CRC',async()=>{
  const context=parserContext();
  const buffer=makeStoredZip('Коллекция/Кот.json','{"name":"Cat"}',{flags:0x0800});
  const entries=await context.readPaletteZipEntries(buffer);
  assert.equal(entries.length,1);
  assert.equal(entries[0].category,'Коллекция');
  assert.equal(JSON.parse(entries[0].text).name,'Cat');
});

test('ZIP parser rejects corrupted CRC',async()=>{
  const context=parserContext();
  const buffer=makeStoredZip('bad.json','{}',{crc:123});
  await assert.rejects(()=>context.readPaletteZipEntries(buffer),/CRC32/);
});

test('ZIP parser rejects encrypted, multi-volume, ZIP64 and unsupported methods',async()=>{
  await assert.rejects(()=>parserContext().readPaletteZipEntries(makeStoredZip('x.json','{}',{flags:1})),/Зашифрованные/);
  await assert.rejects(()=>parserContext().readPaletteZipEntries(makeStoredZip('x.json','{}',{disk:true})),/Многотомные/);
  await assert.rejects(()=>parserContext().readPaletteZipEntries(makeStoredZip('x.json','{}',{zip64:true})),/ZIP64/);
  await assert.rejects(()=>parserContext().readPaletteZipEntries(makeStoredZip('x.json','{}',{method:12})),/не поддерживается/);
});

test('ZIP parser rejects inconsistent local and central headers',async()=>{
  const buffer=makeStoredZip('x.json','{}');
  const bytes=new Uint8Array(buffer);const view=new DataView(buffer);
  view.setUint16(8,1,true);
  await assert.rejects(()=>parserContext().readPaletteZipEntries(buffer),/не совпадает/);
});

