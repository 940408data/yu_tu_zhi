const svgNS = 'http://www.w3.org/2000/svg';
const el = id => document.getElementById(id);
const map = el('map');
const labels = el('map-labels');
const marker = el('selection');
const markerName = el('selection-name');
const highlightRegion = el('highlight-region');
const highlightLocality = el('highlight-locality');
const meta = JSON.parse(el('meta-data').textContent);
const adminTypes = new Set(meta.adminTypes || ['fu','zhou','xian']);
const regions = JSON.parse(el('region-data').textContent);
const regionKey = item => [item.kind,item.sheet,item.name].join('|');
const query = el('query');
const board = el('map-board');
const fullscreenButton = el('fullscreen');
const mapQuery = el('map-query');
const mapResults = el('map-results');
const mapMenu = el('map-search-menu');
const historyCard = el('history-card');
const results = el('results');
const filters = el('filters');
const sheetFilter = el('sheet-filter');
const presets = el('presets');
const layers = el('layers');
const unselect = el('unselect');
const viewRiver = el('view-river');
const zoomIn = el('zoom-in');
const zoomOut = el('zoom-out');
const mapLocation = el('map-location');
const mobile = matchMedia('(max-width: 720px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const types = meta.types || { fu:'府', zhou:'州', xian:'县', water:'河流', wei:'卫所土司', modern:'今地名', other:'其他' };
const area = meta.area;
const inset = meta.inset || meta.area;
const cityCenter = meta.cityCenter;
const near = meta.near || { desktop:[1330,920], mobile:[680,1110] };
const view = { width:0, height:0, x:cityCenter.x, y:cityCenter.y, scale:1, mode:'all', sheet:'main' };
const featureNodes = new Map();
const routeNodes = new Map();
const pointers = new Map();
let selected = null;
let visibleResults = [];
let mapMatches = [];
let category = 'all';
let indexSheet = 'all';
let showAll = false;
let hoverRoute = '';
let moved = false;
let downId = '';
let downOpensDetail = false;

const trim = s => s.normalize('NFKC').toLowerCase().replace(/[\s，、·（）-]+/g,'');
const clamp = (n, a, b) => Math.min(Math.max(n,a),b);
const sheetName = sheet => meta.sheetNames[sheet] || meta.sheetNames.main;
const svg = (tag, attrs) => {
  const node = document.createElementNS(svgNS, tag);
  for (const [name,value] of Object.entries(attrs)) node.setAttribute(name,value);
  return node;
};
const center = bounds => [(bounds.left+bounds.right)/2,(bounds.top+bounds.bottom)/2];

const places = el('place-data').textContent.trim().split(/\r?\n/)
  .filter(line => line && !line.startsWith('#'))
  .map((line,id) => {
    const [name,x,y,type,size,aliases = '',sheet = '',angle = 0,disambig = ''] = line.split('|');
    const kind = Object.hasOwn(types,type) ? type : 'other';
    const [disambigKey = '',disambigLabel = ''] = disambig.split(':');
    return { id,name,x:+x,y:+y,size:+size,angle:+angle,kind,aliases,sheet:sheet || 'main',rawType:type,disambigKey,disambigLabel };
  });
const historyRecords = new Map(
  el('history-data').textContent.trim().split(/\r?\n/)
    .filter(line=>line && !line.startsWith('#'))
    .map(line=>{
      const [key,volume,section,entry,summary]=line.split('|');
      return [key,{volume,section,entry,summary}];
    })
);
const routeKey = item => item.name + (item.sheet === 'detail' ? '@detail' : '');
const placesByRoute = new Map(places.filter(item => item.kind === 'water').map(item => [routeKey(item),item]));

function renderRoutes() {
  const overlay = document.createDocumentFragment();
  for (const line of el('named-rivers').querySelectorAll('[data-river]')) {
    const key = line.dataset.river;
    const item = placesByRoute.get(key);
    if (!item) continue;
    line.classList.add('river-line');
    const list = routeNodes.get(key) || [];
    const coordinates=[...line.getAttribute('d').matchAll(/(\d+),(\d+)/g)]
      .map(([,x,y])=>({x:+x,y:+y}));
    list.push({line,coordinates});
    routeNodes.set(key,list);
    const hit = svg('path',{ d:line.getAttribute('d'),class:'river-hit','data-id':item.id,'data-route':key });
    const title = svg('title',{});
    title.textContent = item.name + ' · ' + sheetName(item.sheet);
    hit.append(title);
    overlay.append(hit);
  }
  el('named-rivers').append(overlay);
}

const largeNames = el('large-name-data').textContent.trim().split(/\r?\n/)
  .filter(line => line && !line.startsWith('#'))
  .map(line => {
    const [name,x,y,size,tint = 0] = line.split('|');
    return [name,+x,+y,+size,+tint];
  });
function renderLabels() {
  const fragment = document.createDocumentFragment();
  for (const [name,x,y,size,tint] of largeNames) {
    const label = svg('text',{x,y,'font-size':size,class:tint?'regional province':'regional'});
    label.textContent = name;
    fragment.append(label);
  }
  const ordered = [...places].sort((a,b) => a.size - b.size);
  for (const item of ordered) {
    if (!item.size) continue;
    const {id,name,x,y,kind,size,angle,rawType} = item;
    const fine = (kind === 'modern' || rawType === 'pass' || size <= 12) ? ' fine extra-fine' :
      ((kind === 'xian' || kind === 'wei') && size < 14) ? ' fine' : '';
    const feature = svg('g',{ class:'feature'+fine,'data-kind':kind,'data-id':id });
    const title = svg('title',{});
    title.textContent = name + ' · ' + types[kind] + ' · ' + sheetName(item.sheet);
    feature.append(title);
    if (['fu','zhou','xian','modern','wei'].includes(kind) && size >= 13) {
      feature.append(svg('circle',{ cx:x,cy:y+4.5,r:kind==='fu'?2.5:1.65,class:'locality-dot' }));
    }
    const label = svg('text',{ x,y,'font-size':size });
    if (angle) label.setAttribute('transform','rotate('+angle+' '+x+' '+y+')');
    label.textContent = name;
    feature.append(label);
    featureNodes.set(id,feature);
    fragment.append(feature);
  }
  labels.append(fragment);
}

function fit(bounds) {
  return Math.min(view.width/(bounds.right-bounds.left),view.height/(bounds.bottom-bounds.top));
}
function nearScale() {
  const [nearWidth,nearHeight] = mobile.matches ? near.mobile : near.desktop;
  const span = mobile.matches ? Math.max(view.width/nearWidth,view.height/nearHeight)
    : Math.min(view.width/nearWidth,view.height/nearHeight);
  return Math.max(span,fit(area));
}
function constrain(value, span, start, end) {
  return span >= end-start ? (start+end)/2 : clamp(value,start+span/2,end-span/2);
}
function activeBounds() {
  return view.sheet==='detail'?inset:area;
}
function draw() {
  if (!view.width || !view.height) return;
  const w=view.width/view.scale, h=view.height/view.scale;
  const bounds=activeBounds();
  view.x=constrain(view.x,w,bounds.left,bounds.right);
  view.y=constrain(view.y,h,bounds.top,bounds.bottom);
  map.classList.toggle('detail-only',view.sheet==='detail');
  map.setAttribute('viewBox',[view.x-w/2,view.y-h/2,w,h].join(' '));
  map.classList.toggle('far',view.scale < .51);
  map.classList.toggle('mid',view.scale < .79);
  for (const button of presets.querySelectorAll('button')) button.setAttribute('aria-pressed',button.dataset.preset===view.mode);
  el('readout').textContent = view.mode === 'all' ? meta.readoutDefault : sheetName(view.sheet);
  const baseScale=view.mode==='main'?nearScale():fit(bounds);
  el('zoom-readout').textContent = Math.round(view.scale/baseScale*100)+'%';
  zoomOut.disabled = view.scale <= fit(bounds)+.001;
  zoomIn.disabled = view.scale >= 3.5;
}
function preset(mode) {
  view.mode=mode;
  view.sheet=mode==='detail'?'detail':'main';
  if (mode==='main') {
    Object.assign(view,cityCenter,{scale:nearScale()});
  } else {
    const bounds=mode==='detail'?inset:area;
    [view.x,view.y]=center(bounds);
    view.scale=fit(bounds);
  }
  draw();
}
function resize() {
  const next=map.getBoundingClientRect();
  if (!next.width || !next.height) return;
  const factor=view.width?view.scale/nearScale():1;
  view.width=next.width;
  view.height=next.height;
  if (view.mode==='area' && selected) {
    frameRegion(selected,regions[regionKey(selected)]);
  } else if (view.mode==='custom' || view.mode==='area') {
    view.mode='custom';
    view.scale=clamp(factor*nearScale(),fit(activeBounds()),3.5);
    draw();
  } else {
    preset(view.mode);
  }
}
function scaleAt(factor,screenX=view.width/2,screenY=view.height/2) {
  const min=fit(activeBounds());
  const next=clamp(view.scale*factor,min,3.5);
  if (next===view.scale) return;
  const shift=1/view.scale-1/next;
  view.x+=(screenX-view.width/2)*shift;
  view.y+=(screenY-view.height/2)*shift;
  view.scale=next;
  view.mode=next===min ? (view.sheet==='detail'?'detail':'all') : 'custom';
  draw();
}
function pan(dx,dy) {
  if (!dx && !dy) return;
  view.x-=dx/view.scale;
  view.y-=dy/view.scale;
  view.mode='custom';
  draw();
}

function styleRoute(key,className,visible) {
  for (const {line} of routeNodes.get(key) || []) line.classList.toggle(className,visible);
}
function updateResultState() {
  for (const button of results.querySelectorAll('button')) {
    button.setAttribute('aria-pressed',+button.dataset.id===selected?.id);
  }
}
function clearSelection() {
  if (!selected) return;
  featureNodes.get(selected.id)?.classList.remove('is-selected');
  if (selected.kind==='water') styleRoute(routeKey(selected),'is-selected',false);
  selected=null;
  historyCard.hidden=true;
  highlightRegion.setAttribute('d','');
  highlightRegion.setAttribute('visibility','hidden');
  highlightLocality.setAttribute('visibility','hidden');
  marker.classList.remove('with-area');
  if (view.mode==='area') view.mode='custom';
  marker.setAttribute('visibility','hidden');
  unselect.hidden=true;
  viewRiver.hidden=true;
  mapLocation.textContent='拖动地图 · 滚轮或双指缩放';
  updateResultState();
}
function nearestChannelPoint(item) {
  let closest=item;
  let best=Infinity;
  for (const {coordinates} of routeNodes.get(routeKey(item)) || []) {
    for (let i=1;i<coordinates.length;i++) {
      const a=coordinates[i-1],b=coordinates[i];
      const dx=b.x-a.x,dy=b.y-a.y;
      const length=dx*dx+dy*dy;
      if (!length) continue;
      const t=clamp(((item.x-a.x)*dx+(item.y-a.y)*dy)/length,0,1);
      const point={x:a.x+t*dx,y:a.y+t*dy};
      const distance=(item.x-point.x)**2+(item.y-point.y)**2;
      if (distance<best) {
        best=distance;
        closest=point;
      }
    }
  }
  return closest;
}
function showAdminArea(item,anchor,region) {
  if (!adminTypes.has(item.kind)) return '';
  marker.classList.add('with-area');
  const type=types[item.kind];
  if (region) {
    highlightRegion.setAttribute('d',region.d);
    highlightRegion.setAttribute('visibility','visible');
    return ' · 原图'+type+'界高亮';
  }

  let nearby=Infinity;
  for (const peer of places) {
    if (peer.id===item.id || peer.kind!==item.kind || peer.sheet!==item.sheet) continue;
    nearby=Math.min(nearby,Math.hypot(item.x-peer.x,item.y-peer.y));
  }
  const radius=clamp(nearby*.48,19,40);
  highlightLocality.setAttribute('cx',anchor.x);
  highlightLocality.setAttribute('cy',anchor.y);
  highlightLocality.setAttribute('rx',radius);
  highlightLocality.setAttribute('ry',radius*.74);
  highlightLocality.setAttribute('visibility','visible');
  return item.kind==='xian' ? ' · 县址周边（未描出独立县界）'
    : ' · 治所周边（未描出独立'+type+'界）';
}

function frameRegion(item,region) {
  const [left,top,right,bottom]=region.bounds;
  const padded={left:left-30,top:top-34,right:right+30,bottom:bottom+30};
  view.sheet=item.sheet;
  [view.x,view.y]=center(padded);
  view.scale=clamp(fit(padded),fit(activeBounds()),3.5);
  view.mode='area';
  draw();
}

function historyEntry(item) {
  const key=item.kind+':'+item.name+(item.disambigKey?':'+item.disambigKey:'');
  return historyRecords.get(key);
}

// A zh-hans wikisource page keeps the traditional spelling in its heading ids
// (濟南府), so the source link must name the heading the way the page does;
// meta.historySource.anchors maps the simplified section names onto them.
const historyAnchor=(volume,section)=>encodeURIComponent(meta.historySource.anchors?.[volume]?.[section] ?? section);

function showHistory(item) {
  const entry=historyEntry(item);
  const source=el('history-source');
  el('history-title').textContent=item.name;
  el('history-ref').textContent=entry
    ? '卷'+entry.volume+' · '+entry.section+(entry.entry!==entry.section?' · '+entry.entry:'')
    : '';
  el('history-text').textContent=entry?.summary ?? meta.historyFallback;
  source.hidden=!entry;
  if (entry) source.href=meta.historySource.urlTemplate.replace('{volume}',entry.volume).replace('{section}',historyAnchor(entry.volume,entry.section));
  historyCard.hidden=false;
  historyCard.scrollTop=0;
}

function locate(item, fromIndex=false) {
  clearSelection();
  selected=item;
  featureNodes.get(item.id)?.classList.add('is-selected');
  const route=item.kind==='water' && routeNodes.has(routeKey(item));
  const region=regions[regionKey(item)];
  if (item.kind==='water' || item.kind==='modern') {
    const checkbox=layers.querySelector('[data-layer="'+item.kind+'"]');
    checkbox.checked=true;
    map.classList.remove('hide-'+item.kind);
  }
  if (route) styleRoute(routeKey(item),'is-selected',true);
  marker.setAttribute('visibility','visible');
  const anchor=route?nearestChannelPoint(item):{x:item.x,y:item.y+5};
  marker.setAttribute('transform','translate('+anchor.x+' '+anchor.y+')');
  markerName.textContent=item.name;
  markerName.setAttribute('text-anchor',anchor.x<170?'start':anchor.x>1310?'end':'middle');
  markerName.setAttribute('y',anchor.y<100?'33':'-25');
  const label=route?' · 河道已高亮':showAdminArea(item,anchor,region);
  mapLocation.textContent=item.name+' · '+types[item.kind]+' · '+sheetName(item.sheet)+label;
  unselect.hidden=false;
  viewRiver.hidden=!route;
  showHistory(item);
  updateResultState();
  if (region) {
    frameRegion(item,region);
  } else if (fromIndex || view.mode==='all' || view.sheet!==item.sheet) {
    const isWater=item.kind==='water';
    const scale=isWater ? Math.max(nearScale(),mobile.matches ? .66 : .83) : (mobile.matches ? .93 : 1.22);
    view.sheet=item.sheet;
    Object.assign(view,{ x:anchor.x,y:anchor.y-10,scale:Math.max(scale,fit(activeBounds())),mode:'custom' });
    draw();
  }
  if (fromIndex && mobile.matches && !isFullscreen()) {
    board.scrollIntoView({behavior:reducedMotion.matches?'instant':'smooth',block:'start'});
  }
}

function fitRiver() {
  if (!selected) return;
  const lines=routeNodes.get(routeKey(selected));
  if (!lines?.length) return;
  const bounds={left:selected.x,top:selected.y,right:selected.x,bottom:selected.y};
  for (const {coordinates} of lines) {
    for (const {x,y} of coordinates) {
      bounds.left=Math.min(bounds.left,x);
      bounds.right=Math.max(bounds.right,x);
      bounds.top=Math.min(bounds.top,y);
      bounds.bottom=Math.max(bounds.bottom,y);
    }
  }
  bounds.left-=24; bounds.top-=32; bounds.right+=24; bounds.bottom+=24;
  view.sheet=selected.sheet;
  [view.x,view.y]=center(bounds);
  view.scale=clamp(fit(bounds),fit(activeBounds()),3.5);
  view.mode='custom';
  draw();
  if (mobile.matches) el('map-board').scrollIntoView({block:'start'});
}

function makeFilter(kind,text) {
  const button=document.createElement('button');
  button.type='button';
  button.className='filter';
  button.dataset.kind=kind;
  button.textContent=text;
  button.setAttribute('aria-pressed',kind===category);
  return button;
}
function findPlaces(word, kind='all', sheet='all') {
  const result=places.filter(item =>
    (kind==='all' || kind===item.kind) && (sheet==='all' || sheet===item.sheet) &&
    (!word || [item.name,item.aliases].some(value=>trim(value).includes(word)))
  );
  if (word) {
    const rank=item=>trim(item.name)===word ? 0 : trim(item.name).startsWith(word) ? 1 : 2;
    result.sort((a,b)=>rank(a)-rank(b) || Number(a.sheet!==view.sheet)-Number(b.sheet!==view.sheet));
  }
  return result;
}

function renderResults() {
  const word=trim(query.value);
  const featured=!word && !showAll && category==='all' && indexSheet==='all';
  const result=findPlaces(word,category,indexSheet);
  visibleResults=featured?result.slice(0,7):result;
  el('clear').hidden=!query.value;
  el('show-all').hidden=!!word || category!=='all' || indexSheet!=='all';
  el('show-all').textContent=showAll?'返回主要地名':'查看全部';
  el('result-count').textContent=featured?'主要地名':result.length+(word?' 项搜索结果':' 处标注');
  renderResultList(results,visibleResults,word);
}

function renderResultList(list, items, word) {
  const fragment=document.createDocumentFragment();
  for (const item of items) {
    const li=document.createElement('li');
    const button=document.createElement('button');
    button.type='button';
    button.className='result';
    button.dataset.id=item.id;
    button.dataset.kind=item.kind;
    button.setAttribute('aria-pressed',item.id===selected?.id);
    const dot=document.createElement('span');
    dot.className='dot';
    dot.setAttribute('aria-hidden','true');
    const strong=document.createElement('b');
    const start=word?item.name.indexOf(word):-1;
    if (start>=0) {
      const mark=document.createElement('mark');
      mark.textContent=item.name.slice(start,start+word.length);
      strong.append(item.name.slice(0,start),mark,item.name.slice(start+word.length));
    } else {
      strong.textContent=item.name;
    }
    const meta=document.createElement('small');
    const context=item.disambigLabel || sheetName(item.sheet);
    meta.textContent=types[item.kind]+' · '+context;
    const arrow=document.createElement('span');
    arrow.className='chevron';
    arrow.setAttribute('aria-hidden','true');
    arrow.textContent='›';
    button.append(dot,strong,meta,arrow);
    li.append(button);
    fragment.append(li);
  }
  if (!items.length) {
    const empty=document.createElement('li');
    empty.className='empty';
    empty.textContent='没有找到相关地名。';
    fragment.append(empty);
  }
  list.replaceChildren(fragment);
  list.scrollTop=0;
}

function clearQuery() {
  query.value='';
  renderResults();
  query.focus();
}

function showMapMatches() {
  const word=trim(mapQuery.value);
  el('map-clear').hidden=!mapQuery.value;
  mapMenu.hidden=!word;
  mapMatches=word?findPlaces(word):[];
  if (word) renderResultList(mapResults,mapMatches,word);
}

function pickMapMatch(item) {
  if (!item) return;
  mapMenu.hidden=true;
  mapQuery.blur();
  map.focus({preventScroll:true});
  locate(item,true);
}

mapQuery.addEventListener('input',showMapMatches);
mapQuery.addEventListener('focus',showMapMatches);
mapQuery.addEventListener('keydown',event=>{
  if (event.key==='Escape' && !mapMenu.hidden) {
    event.preventDefault();
    mapMenu.hidden=true;
  } else if (event.key==='ArrowDown' && !mapMenu.hidden && mapMatches.length) {
    event.preventDefault();
    mapResults.querySelector('button')?.focus();
  }
});
el('map-search-form').addEventListener('submit',event=>{
  event.preventDefault();
  if (!event.isComposing) pickMapMatch(mapMatches[0]);
});
mapResults.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if (button) pickMapMatch(places[+button.dataset.id]);
});
mapResults.addEventListener('keydown',event=>{
  const current=event.target.closest('li');
  if (!current) return;
  if (event.key==='Escape') {
    event.preventDefault();
    mapQuery.focus();
    mapMenu.hidden=true;
  } else if (event.key==='ArrowDown' || event.key==='ArrowUp') {
    event.preventDefault();
    const next=event.key==='ArrowDown'?current.nextElementSibling:current.previousElementSibling;
    if (next) next.querySelector('button')?.focus();
    else if (event.key==='ArrowUp') mapQuery.focus();
  }
});
el('map-clear').addEventListener('click',()=>{
  mapQuery.value='';
  showMapMatches();
  mapQuery.focus();
});
document.addEventListener('pointerdown',event=>{
  if (!el('map-search').contains(event.target)) mapMenu.hidden=true;
});
el('history-close').addEventListener('click',()=>{
  historyCard.hidden=true;
  map.focus({preventScroll:true});
});

function isFullscreen() {
  return document.fullscreenElement===board || board.classList.contains('is-expanded');
}
function updateFullscreen() {
  const active=isFullscreen();
  board.classList.toggle('is-fullscreen',active);
  fullscreenButton.setAttribute('aria-pressed',active);
  fullscreenButton.setAttribute('aria-label',active?'退出地图全屏':'地图全屏');
  el('fullscreen-label').textContent=active?'退出全屏':'全屏';
}
function expandInPage(active) {
  board.classList.toggle('is-expanded',active);
  document.body.classList.toggle('map-expanded',active);
  updateFullscreen();
}
fullscreenButton.addEventListener('click',async()=>{
  if (document.fullscreenElement===board) {
    await document.exitFullscreen();
    return;
  }
  if (board.classList.contains('is-expanded')) {
    expandInPage(false);
    return;
  }
  if (document.fullscreenEnabled && board.requestFullscreen) {
    try {
      await board.requestFullscreen();
      return;
    } catch {
      // Some hosts disallow the Fullscreen API for local files and embeds.
    }
  }
  expandInPage(true);
});
document.addEventListener('fullscreenchange',updateFullscreen);
document.addEventListener('keydown',event=>{
  if (event.key==='Escape' && !event.defaultPrevented && board.classList.contains('is-expanded')) {
    expandInPage(false);
  }
});

filters.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if (!button) return;
  category=button.dataset.kind;
  for (const item of filters.querySelectorAll('button')) item.setAttribute('aria-pressed',item===button);
  renderResults();
});
results.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if (button) locate(places[+button.dataset.id],true);
});
results.addEventListener('keydown',event=>{
  if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
  const li=event.target.closest('li');
  if (!li) return;
  event.preventDefault();
  const next=event.key==='ArrowDown'?li.nextElementSibling:li.previousElementSibling;
  if (next) next.querySelector('button')?.focus();
  else if (event.key==='ArrowUp') query.focus();
});
sheetFilter.addEventListener('change',()=>{
  indexSheet=sheetFilter.value;
  renderResults();
});
query.addEventListener('input',renderResults);
query.addEventListener('keydown',event=>{
  if (event.key==='Escape' && query.value) {
    event.preventDefault();
    clearQuery();
  } else if (event.key==='ArrowDown' && visibleResults.length) {
    event.preventDefault();
    results.querySelector('button')?.focus();
  }
});
el('search').addEventListener('submit',event=>{
  event.preventDefault();
  if (!visibleResults.length) return;
  if (mobile.matches) query.blur();
  locate(visibleResults[0],true);
});
el('clear').addEventListener('click',clearQuery);
el('show-all').addEventListener('click',()=>{
  showAll=!showAll;
  renderResults();
});
unselect.addEventListener('click',clearSelection);
viewRiver.addEventListener('click',fitRiver);
layers.addEventListener('change',event=>{
  const layer=event.target.dataset.layer;
  if (!layer) return;
  map.classList.toggle('hide-'+layer,!event.target.checked);
  if (!event.target.checked && selected?.kind===layer) clearSelection();
});
function openPreset(mode) {
  if (selected && ((mode==='detail' && selected.sheet==='main') ||
      (mode==='main' && selected.sheet==='detail'))) clearSelection();
  preset(mode);
  if (query.value) renderResults();
}
presets.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if (button) openPreset(button.dataset.preset);
});
zoomIn.addEventListener('click',()=>scaleAt(1.25));
zoomOut.addEventListener('click',()=>scaleAt(.8));
el('reset').addEventListener('click',()=>openPreset('all'));

map.addEventListener('wheel',event=>{
  event.preventDefault();
  const rect=map.getBoundingClientRect();
  const delta=event.deltaY*(event.deltaMode===1?15:event.deltaMode===2?view.height:1);
  scaleAt(Math.exp(-clamp(delta,-200,200)*.0027),event.clientX-rect.left,event.clientY-rect.top);
},{passive:false});
function midpoint() {
  const [a,b]=pointers.values();
  return { x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.hypot(a.x-b.x,a.y-b.y) };
}
map.addEventListener('pointerdown',event=>{
  if (event.button!==0 || event.shiftKey || pointers.size>=2) return;
  if (!pointers.size) {
    moved=false;
    downId=event.target.closest('[data-id]')?.dataset.id ?? '';
    downOpensDetail=Boolean(event.target.closest('[data-open-detail]'));
  } else {
    moved=true;
  }
  pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
  map.setPointerCapture(event.pointerId);
  map.focus({preventScroll:true});
  event.preventDefault();
});
map.addEventListener('pointermove',event=>{
  const prev=pointers.get(event.pointerId);
  if (!prev) {
    const key=event.target.closest('[data-route]')?.dataset.route || '';
    if (hoverRoute!==key) {
      styleRoute(hoverRoute,'is-hovered',false);
      hoverRoute=key;
      styleRoute(hoverRoute,'is-hovered',true);
    }
    return;
  }
  const point={x:event.clientX,y:event.clientY};
  const dx=point.x-prev.x,dy=point.y-prev.y;
  if (pointers.size===2) {
    const before=midpoint();
    pointers.set(event.pointerId,point);
    const after=midpoint();
    const rect=map.getBoundingClientRect();
    if (before.distance>1 && after.distance>1) scaleAt(after.distance/before.distance,before.x-rect.left,before.y-rect.top);
    pan(after.x-before.x,after.y-before.y);
  } else if (moved || Math.hypot(dx,dy)>4) {
    pointers.set(event.pointerId,point);
    moved=true;
    map.classList.add('dragging');
    pan(dx,dy);
  }
});
map.addEventListener('pointerleave',()=>{
  styleRoute(hoverRoute,'is-hovered',false);
  hoverRoute='';
});
function finishPointer(event) {
  if (!pointers.delete(event.pointerId) || pointers.size) return;
  map.classList.remove('dragging');
  if (!moved && event.type==='pointerup') {
    if (downId!=='') locate(places[+downId]);
    else if (downOpensDetail) openPreset('detail');
  }
  downId='';
  downOpensDetail=false;
}
for (const event of ['pointerup','pointercancel','lostpointercapture']) map.addEventListener(event,finishPointer);
map.addEventListener('keydown',event=>{
  if (event.target!==map || event.ctrlKey || event.metaKey) return;
  const motion={ArrowLeft:[65,0],ArrowRight:[-65,0],ArrowUp:[0,65],ArrowDown:[0,-65]};
  if (Object.hasOwn(motion,event.key)) pan(...motion[event.key]);
  else if (event.key==='+' || event.key==='=') scaleAt(1.25);
  else if (event.key==='-') scaleAt(.8);
  else if (event.key==='Home') openPreset('all');
  else if (event.key==='Escape' && selected && !isFullscreen()) clearSelection();
  else return;
  event.preventDefault();
});

renderRoutes();
renderLabels();
filters.append(...Object.entries({all:'全部',...types}).map(([kind,title])=>makeFilter(kind,title)));
el('place-count').textContent='收录 '+places.length+' 处';
renderResults();
resize();
new ResizeObserver(resize).observe(map);
mobile.addEventListener('change',resize);
