const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
function resolver(mock) {
 const start=source.indexOf('const ensureCategoryPath = async (categoryKind, path) => {');
 assert.notEqual(start,-1);
 const end=source.indexOf('\n          };',start);
 assert.notEqual(end,-1);
 const snippet=source.slice(start,end+13);
 const factory=new Function('slugify','esdsUniqueName','esdsUniqueId',snippet+'\nreturn ensureCategoryPath;');
 return factory.call(mock,x=>String(x).toLowerCase().replace(/[^a-z0-9]+/g,'-'),(base,names)=>names.includes(base)?base+' (2)':base,(base,ids)=>base+'-'+ids.length);
}
function studio(){return {plugin:{userData:{categories:{palettes:[]}}},getCategories(k){return this.plugin.userData.categories[k].slice();},ensureCategory:async(k,p)=>p};}
test('root destination does not reuse a nested category with the same label',async()=>{
 const m=studio();m.plugin.userData.categories.palettes=[{id:'child',name:'Collection',parentId:'parent'},{id:'parent',name:'Old root',parentId:''}];
 const n=await resolver(m)('palettes','Collection');const node=m.plugin.userData.categories.palettes.find(x=>x.name===n);
 assert.ok(node);assert.equal(node.parentId||'','');assert.notEqual(node.id,'child');
});
test('same leaf names in separate branches are disambiguated',async()=>{
 const m=studio(),resolve=resolver(m);await resolve('palettes','Branch A/Shared');await resolve('palettes','Branch B/Shared');
 const cats=m.plugin.userData.categories.palettes,a=cats.find(x=>x.name==='Branch A'),b=cats.find(x=>x.name==='Branch B');
 assert.ok(a&&b);assert.ok(cats.find(x=>x.parentId===a.id&&x.name==='Shared'));assert.ok(cats.find(x=>x.parentId===b.id&&x.name==='Shared (2)'));
});
test('persisted verification checks full path and item ID',()=>{
 assert.match(source,/target\.categoryPath \|\| target\.category/);assert.match(source,/String\(item\.id \|\| ''\) === target\.id/);assert.match(source,/parentId \? cat\.parentId === parentId : !\(cat\.parentId \|\| ''\)/);
});
