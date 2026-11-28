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
 const factory=new Function('slugify','esdsUniqueName','esdsUniqueId',snippet+'\nreturn ensureCategoryPath;');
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
