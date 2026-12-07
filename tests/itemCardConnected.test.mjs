import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import ts from 'typescript';
const project=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'flow-item-connected-'));
fs.writeFileSync(path.join(temp,'package.json'),'{"type":"module"}');
fs.symlinkSync(path.join(project,'node_modules'),path.join(temp,'node_modules'),'junction');
const modules=['itemDrafts','itemDraftStore.server','itemDraftSource.server','itemCardSource.server','itemDraftHandler.server'];
for(const name of modules){let code=ts.transpileModule(fs.readFileSync(path.join(project,'src/lib',name+'.ts'),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 for(const imported of modules)code=code.replaceAll(`"./${imported}"`,`"./${imported}.js"`);
 fs.writeFileSync(path.join(temp,name+'.js'),code);}
const {searchItemCards,itemCardDetails,readItemCardCatalog}=await import(pathToFileURL(path.join(temp,'itemCardSource.server.js')));
const {draftInputSchema,checkDuplicates,MUHASIB_ITEM_WRITES_ENABLED}=await import(pathToFileURL(path.join(temp,'itemDrafts.js')));
const {createItemDraftStore}=await import(pathToFileURL(path.join(temp,'itemDraftStore.server.js')));
const sourceId='a'.repeat(64);
test('source-switch cache follows database identity and supports missing PicPath',async()=>{
 const originalFetch=globalThis.fetch;
 let databaseGuid='local-fixture',calls=0;
 globalThis.fetch=async(_url,options)=>{
  const query=JSON.parse(options.body).query;
  if(query.includes('database_recovery_status'))return Response.json({success:true,rows:[{serverName:'test',databaseName:'AlmohasebSQL',databaseGuid}]});
  if(query.includes('sys.columns'))return Response.json({success:true,rows:[]});
  assert.ok(!query.includes('i.PicPath'));
  calls++;
  return Response.json({success:true,rows:[]});
 };
 try {
  const local=await readItemCardCatalog(true),firstCalls=calls;
  assert.equal((await readItemCardCatalog()).sourceId,local.sourceId);
  assert.equal(calls,firstCalls);
  databaseGuid='other-fixture';
  assert.notEqual((await readItemCardCatalog()).sourceId,local.sourceId);
  assert.ok(calls>firstCalls);
  globalThis.fetch=async()=>{throw new Error('offline');};
  await assert.rejects(readItemCardCatalog());
 } finally {globalThis.fetch=originalFetch;}
});
const catalog={sourceId,tables:{items:[{itemId:2,scientificName:'Scientific Alpha'}],trades:[{itemId:2,tradeId:9,tradeName:'Trade Beta'}],barcodes:[{itemId:2,unitId:4,barcode:'01'}],units:[{itemId:2,unitId:4,factor:12}],prices:[{itemId:2,stockId:5,chargeId:8,value:12.5}],groups:[],forms:[]}};
after(()=>fs.rmSync(temp,{recursive:true,force:true}));
test('custom code and barcode lookup stay separate from internal ids; normalized names match from two characters',()=>{
 assert.equal(searchItemCards(catalog,'9',1,true).total,1);
 assert.equal(searchItemCards(catalog,'01',1,true).total,1);
 assert.equal(searchItemCards(catalog,'2',1,true).total,0);
 for(const q of ['sc','tr','scientific','trade','  TRADE   BETA  '])assert.equal(searchItemCards(catalog,q).total,1);
 assert.equal(searchItemCards(catalog,'trade beta').rows[0].nameExact,true);
 assert.equal(searchItemCards(catalog,'2').total,0);
 assert.deepEqual(itemCardDetails(catalog,'2').prices,catalog.tables.prices);
 assert.throws(()=>itemCardDetails(catalog,'999'),e=>e.status===404);
});
test('draft preserves original metadata and unit-linked proposed prices without assigning item ids or converting',async()=>{
 const rowId=randomUUID();const input={id:null,version:0,requestId:randomUUID(),sourceId,sourceItemId:'2',sourceTradeIds:['9'],tradeName:'Trade Beta',scientificName:'Scientific Alpha',groupId:'1',formPackagingId:'2',
 packagingRows:[{id:rowId,level:'box',unitName:'box',count:'12',barcode:'01',isDefault:true,sourceUnitId:'4',sourceBarcodeId:'6',quantityRaw:'12',invertedRaw:'1'}],
 salePrices:[{packagingRowId:rowId,price:'45',kind:'retail',isDefault:true}],originalPrices:[{chargeId:'8',stockId:'5',value:'12.5',value2:null,rate:'0',isDefault:true}],expiryType:'without-expiry',reorderPoint:'5',hideFromLists:false};
 assert.equal(draftInputSchema.safeParse(input).success,true);
 const root=path.join(temp,'store');const store=createItemDraftStore(root,path.join(temp,'absent'));
 const {draft}=await store.save(input,{sourceId,complete:true,rows:[{barcode:'01',itemId:'2',itemName:'Trade Beta',packagingLevel:'box',source:'Almohaseb'}],reasons:[]});
 assert.equal(draft.duplicateCheck.candidates.length,0);
 assert.deepEqual((await createItemDraftStore(root,path.join(temp,'absent')).list())[0].originalPrices,input.originalPrices);
 assert.deepEqual(draft.packagingRows,input.packagingRows);assert.deepEqual(draft.salePrices,input.salePrices);
 const newInput={...input,sourceItemId:null,sourceTradeIds:[]};
 assert.ok(checkDuplicates(newInput,[],{sourceId,complete:true,reasons:[],rows:[{barcode:'01',itemId:'2',itemName:'Trade Beta',packagingLevel:'box',source:'Almohaseb'}]},'now').requiresReview);
 assert.equal(MUHASIB_ITEM_WRITES_ENABLED,false);
});
test('read-only live catalog uses existing Connector and resolves a real item without saving',async t=>{
 let real;
 try { real=await readItemCardCatalog(true); } catch { t.skip('Connector unavailable; no item-existence conclusion was made'); return; }
 assert.ok(real.tables.items.length>0);
 const item=real.tables.items.find(i=>real.tables.units.some(u=>u.itemId===i.itemId));
 const detail=itemCardDetails(real,String(item.itemId));
 assert.ok(detail.units.length);assert.equal(searchItemCards(real,String(detail.trades[0]?.tradeName||'')).rows.some(r=>r.itemId===item.itemId),true);
 console.log(JSON.stringify({readOnly:true,itemCount:real.tables.items.length,unitCount:real.tables.units.length,groupCount:real.tables.groups.length,formCount:real.tables.forms.length,exampleItemId:item.itemId}));
});

test('captured barcode mode preserves leading zeros and native name mapping',()=>{
 assert.equal(searchItemCards(catalog,'01',1,true).total,1);
 for(const q of ['2','02','1','unknown'])assert.equal(searchItemCards(catalog,q,1,true).total,0);
 assert.equal(searchItemCards(catalog,'9',1,true).total,1);
 assert.equal(searchItemCards(catalog,'9',1,true,true).total,0,'barcode mode must not treat a trade code as a barcode');
 assert.equal(searchItemCards(catalog,'01',1,true,true).total,1,'exact barcode retains leading zeros');
 const hit=searchItemCards(catalog,'01',1,true).rows[0];
 assert.equal(hit.tradeName,'Trade Beta');
 assert.equal(hit.scientificName,'Scientific Alpha');
 assert.deepEqual(hit.tradeCodes,['9']);
 assert.equal(draftInputSchema.safeParse({id:null,version:0,requestId:randomUUID(),sourceId,sourceItemId:'2',itemCode:'0003',tradeName:'Example',scientificName:'',packagingRows:[],salePrices:[],expiryType:null,reorderPoint:null,hideFromLists:null}).success,true);
});
test('stage1 new draft fields persist only in temporary Flow store and writer stays locked',async()=>{
 const {createItemDraftHandler}=await import(pathToFileURL(path.join(temp,'itemDraftHandler.server.js')));
 const {draftImageSchema}=await import(pathToFileURL(path.join(temp,'itemDrafts.js')));
 const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP1sAAAAASUVORK5CYII=';
 assert.equal(draftImageSchema.safeParse(image).success,true);
 for(const bad of ['data:image/svg+xml;base64,PHN2Zz4=','data:image/png;base64,bm90LXBuZw=='])assert.equal(draftImageSchema.safeParse(bad).success,false);
 const input={id:null,requestId:randomUUID(),version:0,sourceId,tradeName:'Draft fixture',scientificName:'',itemCode:'999999',quantityRounded:true,imageDataUrl:image,packagingRows:[{id:randomUUID(),level:'box',unitName:'box',count:'1',barcode:'009999',isDefault:true}],salePrices:[],expiryType:'without-expiry',reorderPoint:null,hideFromLists:true};
 const root=path.join(temp,'stage1-store'),store=createItemDraftStore(root,path.join(temp,'no-legacy'));
 const saved=await store.save(input,{sourceId:null,complete:false,rows:[],reasons:['offline']});
 const restored=(await createItemDraftStore(root,path.join(temp,'no-legacy')).list())[0];
 assert.equal(restored.itemCode,input.itemCode);assert.equal(restored.quantityRounded,true);assert.equal(restored.imageDataUrl,image);assert.equal(restored.hideFromLists,true);assert.equal(saved.draft.duplicateCheck.status,'incomplete');
 let sourceCalls=0;const handler=createItemDraftHandler(store,async()=>{sourceCalls++;throw new Error('Must not access SQL');});
 for(const action of ['publish','muhasib-save'])assert.equal((await handler(new Request(`http://localhost/_flow/item-drafts?action=${action}`,{method:'POST'}))).status,423);
 assert.equal(sourceCalls,0);assert.equal(MUHASIB_ITEM_WRITES_ENABLED,false);
 assert.equal(draftInputSchema.safeParse({...input,sourceItemId:'2',itemCode:'3'}).success,true);
 const {itemCode,...newDraft}=input;
 const duplicateHandler=createItemDraftHandler(store,async()=>({sourceId:null,complete:false,rows:[],reasons:['offline']}));
 const duplicateResponse=await duplicateHandler(new Request('http://localhost/_flow/item-drafts?action=save',{method:'POST',headers:{'content-type':'application/json',origin:'http://localhost'},body:JSON.stringify({...newDraft,id:null,version:0,requestId:randomUUID(),tradeName:'  DRAFT   FIXTURE  '})}));
 assert.equal(duplicateResponse.status,409);assert.equal((await duplicateResponse.json()).code,'EXACT_NAME_EXISTS');
});
