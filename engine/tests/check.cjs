// Behavioural checks for one built map. Map-specific expectations live in
// maps/<id>/spec.json; everything else is derived from the map's own data.
//   node engine/tests/check.cjs --map=<id>
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const root=join(__dirname,'..','..');
const engine=join(root,'engine');
const mapId=(process.argv.slice(2).find(a=>a.startsWith('--map='))||'--map=sichuan').split('=')[1];
const mapDir=join(root,'maps',mapId);
const readEngine=file=>readFileSync(join(engine,file),'utf8');
const readMap=file=>readFileSync(join(mapDir,file),'utf8');
const page=readFileSync(join(root,'dist',mapId+'.html'),'utf8');
const validate=readEngine('app.js');
const ref=readMap('places.txt').trim();
const regionData=readMap('regions.json');
const regions=JSON.parse(regionData);
const historyData=readMap('history.txt');
const spec=JSON.parse(readMap('spec.json'));
const metaJson=page.match(/<script type="application\/json" id="meta-data">\n([\s\S]*?)\n<\/script>/)[1];
const largeNamesData=page.match(/<script type="text\/plain" id="large-name-data">\n([\s\S]*?)\n<\/script>/)[1];
const meta=JSON.parse(metaJson);
const types=meta.types || { fu:'府', zhou:'州', xian:'县', water:'河流', wei:'卫所土司', modern:'今地名', other:'其他' };
const sheetMain=meta.sheetNames.main, sheetDetail=meta.sheetNames.detail;
const hasDetail=Boolean(meta.inset && sheetDetail);
const rows=ref.split('\n').filter(line=>line && !line.startsWith('#'));
const expected=rows.length;
const template=readEngine('sheet.svg').replace('<!--VECTOR-->',readMap('geometry.svg'));
const riverPaths=[...template.matchAll(/<path data-river="([^"]+)" d="([^"]+)"\/>/g)];
const probe=spec.probe;
const detail=hasDetail?spec.detail:null;
const regionNames=spec.regions || Object.keys(regions).filter(key=>key.startsWith('fu|main|')).map(key=>key.split('|')[2]);
const riverRoute=spec.riverRoute || riverPaths[0][1];
const waterProbe=spec.waterProbe;
// Same normalisation the app applies before matching names and aliases.
const trim=s=>s.normalize('NFKC').toLowerCase().replace(/[\s，、·（）-]+/g,'');
const placeRows=rows.map(row=>{
  const [name,x,y,kind,size,aliases='',sheet='main']=row.split('|');
  return {name,aliases,sheet:sheet || 'main',kind};
});
const countPlaces=(word,sheet='all')=>{
  const w=trim(word);
  return placeRows.filter(p=>(sheet==='all' || p.sheet===sheet) && [p.name,p.aliases].some(v=>trim(v).includes(w))).length;
};
const historyKeys=new Set();
const usedSections=new Set();
const missingHistoryName=spec.missing || placeRows.find(p=>p.kind==='modern' && !historyData.split('\n').some(line=>line.startsWith('modern:'+p.name+'|')))?.name;
class Node {
  constructor(tag='div') {
    this.tag=tag;this.attributes={};this.children=[];this.dataset={};this.events={};this.value='';
    const classNames=new Set();
    this.classList={
      add:name=>classNames.add(name),remove:name=>classNames.delete(name),contains:name=>classNames.has(name),
      toggle(name,force){if(force) classNames.add(name);else classNames.delete(name);}
    };
  }
  setAttribute(key,value){
    this.attributes[key]=String(value);
    if(key.startsWith('data-')) this.dataset[key.slice(5)]=String(value);
    if(key==='class') for(const cls of value.split(' ')) this.classList.add(cls);
  }
  getAttribute(key){return this.attributes[key];}
  append(...nodes){for(const child of nodes) this.children.push(...(child.tag==='fragment'?child.children:[child]));}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  set textContent(value){this.children=[value];}
  get textContent(){return this.children.map(child=>typeof child==='string'?child:child.textContent).join('');}
  addEventListener(event,callback){this.events[event]=callback;}
  dispatch(event,props={}){return this.events[event]({target:this,preventDefault(){},...props});}
  querySelectorAll(selector){
    const check=selector.startsWith('[data-') ? node=>{
      const [,key,value]=selector.match(/\[data-([a-z]+)(?:="([^"]*)")?\]/);
      return value ? node.dataset[key]===value : Object.hasOwn(node.dataset,key);
    }:node=>node.tag===selector;
    return this.children.flatMap(node=>typeof node==='string'?[]:[...(check(node)?[node]:[]),...node.querySelectorAll(selector)]);
  }
  querySelector(selector){return this.querySelectorAll(selector)[0];}
  contains(node){return node===this || this.children.some(child=>typeof child!=='string' && child.contains(node));}
  setPointerCapture(){}
  focus(){}
  blur(){}
  scrollIntoView(){this.scrolled=true;}

}

function makeApp(width,height,mobile,nativeFullscreen=false) {
  const registry=new Map();
  const get=id=>{
    if(!registry.has(id)) registry.set(id,new Node(id==='map-labels'?'g':'div'));
    return registry.get(id);
  };
  get('map').getBoundingClientRect=()=>({width,height,left:0,top:0});
  get('place-data').textContent=ref;
  get('region-data').textContent=regionData;
  get('history-data').textContent=historyData;
  get('meta-data').textContent=metaJson;
  get('large-name-data').textContent=largeNamesData;
  for(const value of ['main','detail','all']){
    const node=new Node('button');
    node.dataset.preset=value;
    get('presets').append(node);
  }
  for(const value of ['water','modern','grid','border']){
    const node=new Node('input');
    node.dataset.layer=value;
    node.checked=true;
    get('layers').append(node);
  }
  for(const [,river,d] of riverPaths){
    const node=new Node('path');
    node.setAttribute('data-river',river);
    node.setAttribute('d',d);
    get('named-rivers').append(node);
  }
  const doc=Object.assign(new Node('document'),{
    body:get('body'),getElementById:get,createElement:tag=>new Node(tag),
    createElementNS:(_,tag)=>new Node(tag),createDocumentFragment:()=>new Node('fragment'),
    fullscreenEnabled:nativeFullscreen,fullscreenElement:null
  });
  if (nativeFullscreen) {
    get('map-board').requestFullscreen=async()=>{
      doc.fullscreenElement=get('map-board');
      doc.dispatch('fullscreenchange');
    };
    doc.exitFullscreen=async()=>{
      doc.fullscreenElement=null;
      doc.dispatch('fullscreenchange');
    };
  }
  registry.set('document',doc);
  vm.runInNewContext(validate,{
    document:doc,
    ResizeObserver:class{observe(){}},matchMedia:q=>({matches:q.includes('720') && mobile,addEventListener(){}})
  });
  return get;
}

// Data invariants: every region is a valid polygon tied to a place, the page is
// self-contained, and every history record points at a listed place and volume.
for (const [regionKey,region] of Object.entries(regions)) {
  const [type,sheet,name]=regionKey.split('|');
  assert(rows.some(row=>{
    const [n,,,kind,,,placeSheet]=row.split('|');
    return n===name && kind===type && (placeSheet || 'main')===sheet;
  }),regionKey);
  assert(region.d.startsWith('M') && region.d.endsWith('Z'),regionKey);
  assert(region.bounds[0]<region.bounds[2] && region.bounds[1]<region.bounds[3],regionKey);
}
assert(!/<(?:img|image|canvas)\b|data:image|@import|<script[^>]+src=|<link\b/i.test(page));
const placeKeys=new Set(rows.map(row=>{
  const parts=row.split('|');
  const [name,x,,rawKind]=parts;
  const kind=Object.hasOwn(types,rawKind)?rawKind:'other';
  const disambig=parts[8]||'';
  const disambigKey=disambig?disambig.split(':')[0]:'';
  return kind+':'+name+(disambigKey?':'+disambigKey:'');
}));
for(const line of historyData.trim().split('\n')){
  if(!line || line.startsWith('#')) continue;
  const [key,volume,section,entry,summary]=line.split('|');
  assert(placeKeys.has(key),key);
  assert(!historyKeys.has(key),key);
  assert(meta.historySource.validVolumes.includes(volume) && section && entry && summary,key);
  historyKeys.add(key);
  usedSections.add(volume+'/'+section);
}
for(const [volume,anchors] of Object.entries(meta.historySource.anchors || {})){
  assert(meta.historySource.validVolumes.includes(volume) && Object.keys(anchors).every(section=>usedSections.has(volume+'/'+section)),'historySource.anchors has an entry no history line uses: '+volume);
}
assert(historyKeys.size>=(spec.historyMin || 1));
assert(probe && waterProbe && missingHistoryName,'spec needs probe, waterProbe and a modern place or "missing"');
const probeKey='fu|'+(probe.sheet===sheetDetail?'detail':'main')+'|'+probe.place;
assert(regions[probeKey],'spec.probe must name a 府 with a traced region: '+probeKey);
assert(riverPaths.some(([,river])=>river===riverRoute),'spec.riverRoute has no traced route: '+riverRoute);
const covers=(view,bounds,pad=0)=>{
  const [x,y,w,h]=view.split(' ').map(Number);
  return x<=bounds[0]+pad && y<=bounds[1]+pad && x+w>=bounds[2]-pad && y+h>=bounds[3]-pad;
};
// The view is constrained to the sheet, so compare against the raw route
// extent rather than the padding fitRiver adds around it.
const routeBounds=key=>{
  const points=riverPaths.filter(([,river])=>river===key).flatMap(([, ,d])=>[...d.matchAll(/(\d+),(\d+)/g)].map(([,x,y])=>[+x,+y]));
  const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
  return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
};

async function main() {
for(const [width,height,mobile,native] of [[955,690,false,true],[360,523,true,false]]){
  const get=makeApp(width,height,mobile,native);
  const map=get('map'),search=get('query'),results=get('results'),caption=get('map-location');
  const firstView=map.getAttribute('viewBox');
  assert.equal(get('readout').textContent,meta.readoutDefault);
  assert(get('zoom-out').disabled);
  await get('fullscreen').dispatch('click');
  assert(get('map-board').classList.contains('is-fullscreen'));
  assert.equal(get('fullscreen').getAttribute('aria-pressed'),'true');
  assert.equal(get('fullscreen-label').textContent,'退出全屏');
  assert.equal(get('body').classList.contains('map-expanded'),!native);
  const mapQuery=get('map-query');
  mapQuery.value=probe.place;
  mapQuery.dispatch('input');
  const mapResults=get('map-results');
  const details=mapResults.querySelectorAll('button').find(button=>button.textContent.includes(probe.mapSearchSheet || probe.sheet));
  assert(details,probe.place+' '+(probe.mapSearchSheet || probe.sheet));
  mapResults.dispatch('click',{target:{closest:()=>details}});
  assert(get('map-search-menu').hidden);
  assert.equal(get('history-card').hidden,false);
  assert.equal(get('history-title').textContent,probe.place);
  assert.match(get('history-text').textContent,new RegExp(probe.historyText));
  assert.match(get('history-source').href,new RegExp('卷'+probe.volume+'#'));
  if(probe.anchor) assert(get('history-source').href.endsWith('#'+encodeURIComponent(probe.anchor)),'source link should land on the heading '+probe.anchor);
  assert.equal(map.classList.contains('detail-only'),(probe.mapSearchSheet || probe.sheet)===sheetDetail);
  get('history-close').dispatch('click');
  assert(get('history-card').hidden);
  if(native) await get('fullscreen').dispatch('click');
  else get('document').dispatch('keydown',{key:'Escape'});
  assert(!get('map-board').classList.contains('is-fullscreen'));
  assert.equal(get('fullscreen-label').textContent,'全屏');

  mapQuery.value=missingHistoryName;
  mapQuery.dispatch('input');
  get('map-search-form').dispatch('submit');
  assert.match(get('history-text').textContent,/暂无已核对/);
  assert(get('history-source').hidden);
  get('map-clear').dispatch('click');
  assert(get('map-search-menu').hidden);
  get('unselect').dispatch('click');
  assert(get('history-card').hidden);
  const lines=get('named-rivers');
  const route=lines.children.filter(node=>node.dataset.river===riverRoute);
  const query=q=>{search.value=q;search.dispatch('input');return results.querySelectorAll('button');};
  const pick=preset=>get('presets').dispatch('click',{target:{closest:()=>get('presets').children.find(node=>node.dataset.preset===preset)}});
  assert.equal(get('place-count').textContent,'收录 '+expected+' 处');
  assert.equal(results.querySelectorAll('button').length,Math.min(7,expected));
  assert(route.length>0 && route[0].classList.contains('river-line'));
  pick('main');
  const near=map.getAttribute('viewBox');
  for(const [word,count] of Object.entries({...spec.queries,'不存在的地名':0})) assert.equal(query(word).length,count,word);
  if(hasDetail){
    query(probe.place);
    const sheet=get('sheet-filter');
    for(const value of ['detail','main','all']){
      sheet.value=value;
      sheet.dispatch('change');
      const shown=results.querySelectorAll('button');
      assert.equal(shown.length,countPlaces(probe.place,value),probe.place+' '+value);
      assert(shown.every(button=>value==='all' || button.textContent.includes(value==='detail'?sheetDetail:sheetMain)),value);
    }
  }

  const region=get('highlight-region'), locality=get('highlight-locality');
  const choose=(word,sheet)=>{
    const matches=query(word);
    const match=matches.find(button=>button.textContent.includes(sheet));
    assert(match,word+' '+sheet);
    results.dispatch('click',{target:{closest:()=>match}});
  };
  choose(probe.place,probe.sheet);
  assert.equal(region.getAttribute('d'),regions[probeKey].d);
  assert.equal(region.getAttribute('visibility'),'visible');
  assert.match(caption.textContent,new RegExp('原图'+types.fu+'界高亮'));
  assert(covers(map.getAttribute('viewBox'),regions[probeKey].bounds));
  if(hasDetail){
    const detailKey='fu|detail|'+probe.place;
    if(regions[detailKey]){
      choose(probe.place,sheetDetail);
      assert.equal(region.getAttribute('d'),regions[detailKey].d);
      assert(map.classList.contains('detail-only'));
    }
    choose(detail.place,detail.sheet);
    assert.equal(locality.getAttribute('visibility'),'visible');
    assert(+locality.getAttribute('rx')>0 && +locality.getAttribute('ry')>0);
    assert.equal(region.getAttribute('visibility'),'hidden');
    assert.match(caption.textContent,/县址周边/);
  }
  for(const name of regionNames){
    const key='fu|main|'+name;
    assert(regions[key],key);
    choose(name,sheetMain);
    assert.equal(region.getAttribute('d'),regions[key].d);
    assert.equal(locality.getAttribute('visibility'),'hidden');
  }
  map.dispatch('keydown',{key:'Escape'});
  assert.equal(region.getAttribute('visibility'),'hidden');
  assert.equal(locality.getAttribute('visibility'),'hidden');

  get('clear').dispatch('click');
  const water=get('filters').querySelectorAll('button').find(button=>button.dataset.kind==='water');
  get('filters').dispatch('click',{target:{closest:()=>water}});
  assert(results.querySelectorAll('button').every(button=>button.dataset.kind==='water'));
  assert.equal(results.querySelectorAll('button').length,placeRows.filter(p=>p.kind===water.dataset.kind).length);
  assert.equal(query(waterProbe.place).length,placeRows.filter(p=>p.kind==='water' && [p.name,p.aliases].some(v=>trim(v).includes(trim(waterProbe.place)))).length);
  get('search').dispatch('submit');
  assert.equal(caption.textContent,waterProbe.place+' · '+types.water+' · '+sheetMain+' · 河道已高亮');
  if(waterProbe.historyText) assert.match(get('history-text').textContent,new RegExp(waterProbe.historyText));
  assert(lines.children.some(node=>node.dataset.river===waterProbe.place && node.classList.contains('is-selected')));
  query(riverRoute);
  get('search').dispatch('submit');
  assert.match(caption.textContent,/河道已高亮/);
  assert.equal(get('selection-name').textContent,riverRoute);
  assert(route.every(node=>node.classList.contains('is-selected')));
  assert.equal(region.getAttribute('visibility'),'hidden');
  assert.equal(locality.getAttribute('visibility'),'hidden');
  assert.equal(get('view-river').hidden,false);
  get('view-river').dispatch('click');
  assert(covers(map.getAttribute('viewBox'),routeBounds(riverRoute)));
  if(mobile) assert(get('map-board').scrolled);
  const waterLayer=get('layers').querySelector('[data-layer="water"]');
  waterLayer.checked=false;
  get('layers').dispatch('change',{target:waterLayer});
  assert(map.classList.contains('hide-water'));
  assert.equal(get('selection').getAttribute('visibility'),'hidden');
  get('search').dispatch('submit');
  assert(waterLayer.checked && !map.classList.contains('hide-water'));
  get('unselect').dispatch('click');
  assert(route.every(node=>!node.classList.contains('is-selected')));
  if(hasDetail){
    query(detail.river);
    const insetResult=results.querySelectorAll('button').find(button=>button.textContent.includes(sheetDetail));
    assert(insetResult,detail.river+' '+sheetDetail);
    results.dispatch('click',{target:{closest:()=>insetResult}});
    assert.equal(caption.textContent,detail.river+' · '+types.water+' · '+sheetDetail+' · 河道已高亮');
    assert(lines.children.some(node=>node.dataset.river===detail.river+'@detail' && node.classList.contains('is-selected')));
    pick('detail');
    assert(map.classList.contains('detail-only'));
    assert(covers(map.getAttribute('viewBox'),[meta.inset.left,meta.inset.top,meta.inset.right,meta.inset.bottom],.01));
  }
  pick('all');
  assert(!map.classList.contains('detail-only'));
  const overview=map.getAttribute('viewBox');
  assert.equal(overview,firstView);
  const area=[meta.area.left,meta.area.top,meta.area.right,meta.area.bottom];
  assert(covers(overview,area,.01));
  get('zoom-in').dispatch('click');
  assert(+map.getAttribute('viewBox').split(' ')[2]<+overview.split(' ')[2]);
  pick('main');
  assert.equal(map.getAttribute('viewBox'),near);
  map.dispatch('keydown',{key:'ArrowDown'});
  assert(+map.getAttribute('viewBox').split(' ')[1]>+near.split(' ')[1]);
  map.dispatch('keydown',{key:'Home'});
  assert.equal(map.getAttribute('viewBox'),overview);
  pick('main');
  const hit=lines.children.find(node=>node.dataset.route===riverRoute);
  map.dispatch('pointerdown',{button:0,pointerId:1,clientX:30,clientY:40,target:{closest:()=>hit}});
  map.dispatch('pointerup',{type:'pointerup',pointerId:1});
  assert.equal(get('selection-name').textContent,riverRoute);

}
console.log('Checks passed for '+mapId+': '+expected+' labels and '+historyKeys.size+
  ' history records. Fullscreen, map search, region highlights and layer controls passed.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
