"""Trace colored map geometry as connected SVG paths. The reference is a build-time input."""
import json
from pathlib import Path

from argparse import ArgumentParser

import contourpy
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra

parser = ArgumentParser(description='Trace an atlas sheet using per-map trace tuning.')
parser.add_argument('reference', type=Path, help='Path to the preprocessed atlas sheet')
parser.add_argument('--map', default='sichuan', help='Map id; reads src/meta.json for trace tuning')
args = parser.parse_args()
DIR = Path(__file__).resolve().parents[2] / 'maps' / args.map
meta = json.loads((DIR / 'meta.json').read_text(encoding='utf-8'))
rcfg = meta['trace']['reference']
with Image.open(args.reference) as reference:
    if reference.size != tuple(meta['trace']['referenceSize']):
        parser.error(f"The reference must match the {meta['trace']['referenceSize']} coordinate system.")
    rgb = np.asarray(reference.convert('RGB'), dtype=np.int16)
red, green, blue = rgb.transpose(2,0,1)
height, width = red.shape
xy = np.mgrid[:height,:width]
y, x = xy
vm = rcfg['validMain']; vd = rcfg.get('validDetail')
valid_main = (x >= vm['xMin']) & (x <= vm['xMax']) & (y >= vm['yMin']) & (y <= vm['yMax']) & ((x < vm['cutX']) | (y < vm['cutY']))
valid_detail = np.zeros_like(valid_main)
if vd:
    valid_detail = (x >= vd['xMin']) & (x <= vd['xMax']) & (y >= vd['yMin']) & (y <= vd['yMax'])
    valid_detail &= ((x < vd['cutX']) | (y < vd['cutY']))
valid = valid_main | valid_detail

def rdp(coords, threshold):
    if len(coords) < 3:
        return coords
    p, q = coords[0], coords[-1]
    d = q - p
    length = np.hypot(*d)
    w = coords[1:-1] - p
    distances = np.abs(w[:,0]*d[1] - w[:,1]*d[0]) / length if length else np.hypot(w[:,0],w[:,1])
    cut = distances.argmax() + 1
    if distances[cut-1] <= threshold:
        return np.stack((p, q))
    return np.concatenate((rdp(coords[:cut+1], threshold)[:-1], rdp(coords[cut:], threshold)))

def vector_areas(field, colors, steps, origin=(0,0)):
    sx, sy = origin
    grid = contourpy.contour_generator(x=np.arange(field.shape[1])*steps+sx,
        y=np.arange(field.shape[0])*steps+sy, z=field, fill_type='OuterOffset')
    out = []
    for low, high, color, min_area in colors:
        contours, offsets = grid.filled(low,high)
        d = []
        for points, starts in zip(contours,offsets):
            for a,b in zip(starts,starts[1:]):
                p = points[a:b]
                u,v=p.T
                area=abs(np.dot(u,np.roll(v,1))-np.dot(v,np.roll(u,1)))/2
                if area < min_area:
                    continue
                p=rdp(p,1.75 if steps > 2 else 1.25)
                d.append(path(p[:-1])+'Z')
        out.append('<path fill-rule="evenodd" fill="'+color+'" d="'+''.join(d)+'"/>')
    return '\n'.join(out)

def skeleton(mask):
    a = np.pad(mask,1)
    for _ in range(12):
        modified = False
        for phase in (0,1):
            n = [a[:-2,1:-1],a[:-2,2:],a[1:-1,2:],a[2:,2:],a[2:,1:-1],a[2:,:-2],a[1:-1,:-2],a[:-2,:-2]]
            count = np.add.reduce(n,axis=0,dtype=np.uint8)
            links = np.add.reduce([~p & q for p,q in zip(n,n[1:]+n[:1])],axis=0,dtype=np.uint8)
            delete = (a[1:-1,1:-1] & (count >= 2) & (count <= 6) & (links == 1))
            if phase == 0:
                delete &= ~(n[0]&n[2]&n[4]) & ~(n[2]&n[4]&n[6])
            else:
                delete &= ~(n[0]&n[2]&n[6]) & ~(n[0]&n[4]&n[6])
            if delete.any():
                a[1:-1,1:-1][delete] = False
                modified=True
        if not modified:
            break
    return a[1:-1,1:-1]

DIRS = ((1,0),(-1,0),(0,1),(0,-1),(1,1),(-1,1),(1,-1),(-1,-1))

def lines(mask, min_support, min_length, tolerance):
    flags, n = ndi.label(mask,np.ones((3,3)))
    main = np.bincount(flags.ravel()) >= min_support
    main[0] = False
    thin = skeleton(main[flags])
    ps = set(zip(*np.nonzero(thin)))
    def neighbors(p):
        a,b=p
        for dx,dy in DIRS:
            q=(a+dy,b+dx)
            if q not in ps:
                continue
            if dx and dy and ((a+dy,b) in ps or (a,b+dx) in ps):
                continue
            yield q
    graph = {p: list(neighbors(p)) for p in ps}
    seen=set()
    starts = sorted(ps,key=lambda p:(len(graph[p]) == 2,p[0],p[1]))
    for p in starts:
        for q in graph[p]:
            if (p,q) in seen:
                continue
            points=[p]
            a,b=p,q
            while True:
                points.append(b)
                seen.update(((a,b),(b,a)))
                if len(graph[b]) != 2:
                    break
                c = next(i for i in graph[b] if i != a)
                if (b,c) in seen:
                    break
                a,b=b,c
            if len(points) >= min_length or (len(points) >= 4 and len(graph[p]) >= 3 and len(graph[points[-1]]) >= 3):
                yield rdp(np.array(points,dtype=float)[:,::-1],tolerance)

def path(points):
    p=np.rint(points).astype(int)
    if not len(p):
        return ''
    return 'M'+ ' '.join(f'{a},{b}' for a,b in p)

def paths(parts, limit=55_000):
    out=[]
    s=''
    for p in parts:
        d=path(p)
        if len(s)+len(d)>limit:
            out.append('<path d="'+s+'"/>')
            s=''
        s+=d
    if s:
        out.append('<path d="'+s+'"/>')
    return '\n'.join(out)

# The atlas uses cyan for water and for its coordinate grid. Extract the long
# straight strokes first so that each can be displayed separately.
chroma=(green.astype(float)+blue)*.5-red
cyan=((chroma>16)&(green-red>11)&(blue-red>13)&(green>=blue-30)&(blue>=green-34)&valid)
def line_model(candidates, hor, slope_set, off_set, fixed, curve_set=(0.,)):
    # y = b + m*t + c*t² with t measured from the first fitted column/row; the
    # curvature is only searched when the sheet's graticule calls for it.
    t = fixed-fixed[0]
    best = (0,None,None,None)
    for c in curve_set:
        for m in slope_set:
            for b in off_set:
                i = np.rint(b+m*t+c*t*t).astype(int)
                i = np.clip(i,0,candidates.shape[0 if hor else 1]-1)
                hits = candidates[i,fixed] if hor else candidates[fixed,i]
                n = np.sum(hits)
                if n > best[0]:
                    best = (n,b,m,c)
    return best

def grid_vectors():
    cyan_near=ndi.maximum_filter(cyan,size=3)
    # Rules must also read as ink: over the cyan sea the plain cyan test is
    # true everywhere, so only strokes that absorb red stand out there.
    grid_ink=cyan_near&(ndi.uniform_filter(red.astype(float),size=9)-red>40)
    stroke = np.zeros_like(cyan)
    geo=[]
    def trace(hor, start, end, b0, slopes, offsets, inside, curves=(0.,)):
        # A slight scan rotation makes the prime-scored runs depart slightly
        # from the endpoints. Fit only within the map window and reserve the
        # inset for its own set of horizontal and vertical rules.
        u=np.arange(start,end+1,3)
        n,b,m,c=line_model(grid_ink,hor,slopes,np.arange(b0-offsets,b0+offsets+1),u,curves)
        if n < .32*len(u):
            return
        span=end-start
        mid=span//2
        a=b
        mid_v=b+m*mid+c*mid*mid
        b2=b+m*span+c*span*span
        coords=np.stack((x,y) if hor else (y,x))
        t=coords[0]-start
        distance=abs(coords[1]-(a+m*t+c*t*t))
        part = distance < 3.2
        stroke[:] |= part & inside & (coords[0]>=start-1)&(coords[0]<=end+1)
        if hor:
            geo.append(np.array([(start,a),(start+mid,mid_v),(end,b2)]))
        else:
            geo.append(np.array([(a,start),(mid_v,start+mid),(b2,end)]))
    grid = rcfg['grid']
    for gid, hor, inside in [('mainHorizontal', True, valid_main), ('mainVertical', False, valid_main), ('detailHorizontal', True, valid_detail), ('detailVertical', False, valid_detail)]:
        if gid not in grid:
            continue
        group = grid[gid]
        slopes = np.arange(group['slopeRange'][0], group['slopeRange'][1], group['slopeStep'])
        curves = np.arange(*group['curveRange']) if 'curveRange' in group else (0.,)
        for b0 in group['intercepts']:
            end = group['end'] if 'splitThreshold' not in group else (group['end'] if b0 < group['splitThreshold'] else group['splitEnd'])
            trace(hor, group['start'], end, b0, slopes, group['offset'], inside, curves)
    return geo,stroke

grid, grid_mask = grid_vectors()

purple_strength=(red+blue)*.5-green
purple_raw=(purple_strength>20)&(red-green>16)&(blue-green>13)&(blue>red-56)&valid
purple_density=ndi.uniform_filter(purple_raw.astype(float),size=7)
band=ndi.binary_closing(purple_density>.21,iterations=2)&valid
# Sheets that print the 府界 as a dotted band close into a chain of lumps. With
# boundaryWidth set, the dots are bridged (bandDilation, bandClosing), the
# centreline is skeletonised and rebuilt as a ribbon of even width instead.
ribbon=np.where(band,1.,0.)
if rcfg.get('boundaryWidth'):
    r=rcfg['boundaryWidth']//2
    disk=np.add.outer(np.arange(-r,r+1)**2,np.arange(-r,r+1)**2)<=r*r
    solid=ndi.binary_closing(ndi.binary_dilation(band,iterations=rcfg.get('bandDilation',0)),iterations=rcfg.get('bandClosing',0))&valid
    centre=Image.fromarray(np.zeros_like(band,dtype=np.uint8))
    pen=ImageDraw.Draw(centre)
    for line in lines(solid,20,10,1.):
        pen.line([tuple(p) for p in np.rint(line).astype(int)],fill=1,width=1)
    ribbon=ndi.gaussian_filter(np.where(ndi.binary_dilation(np.asarray(centre,dtype=bool),structure=disk),1.,0.),1.)
boundary = vector_areas(ribbon[::2,::2],[(.49,10,'#bb72b8',14)],2)
county_outline = paths(lines(ndi.binary_closing(purple_raw & ~band,iterations=1)&valid,20,8,.85))

raw_water=cyan & ~grid_mask & ~(ndi.maximum_filter(band,size=3))
# Rivers running under a 府界 band are hidden from raw_water but must still guide named rivers.
snap_water=raw_water | (cyan & ~grid_mask)
border_water=(blue-red>33)&(green-red>3)&(blue-green>12)&valid
raw_water |= border_water & ~grid_mask
snap_water |= border_water & ~grid_mask
water_ink=(ndi.gaussian_filter(raw_water.astype(float),.58)>.19)&valid
water_ink=ndi.binary_closing(water_ink,iterations=1)
water_paths=paths(lines(water_ink,16,7,.9))
lake_core=ndi.binary_opening(ndi.binary_closing(raw_water,iterations=2),iterations=4)
lake=ndi.binary_fill_holes(ndi.binary_dilation(lake_core,iterations=2)) & valid
water_fill=vector_areas(lake[::2,::2],[(.5,5,'#9fd2dc',65)],2)

russet=(red-green>21)&(red-blue>26)&(green>blue-11)&(red>83)&(blue<217)&valid
russet &= ~band
brown_paths= paths(lines(ndi.binary_closing(russet,iterations=1), 21,10,1.1))

# Region shading is a small set of contour rings, apart from lettering and map lines.
pink = ndi.gaussian_filter(((red-blue)*.13+purple_strength).astype(float), 7.0)
pink = pink + np.maximum(0,ndi.gaussian_filter(purple_strength.astype(float),24))* .1
wash_field= np.where(valid,pink,-2)[::4,::4]
wash = vector_areas(wash_field,[(2.65,5.3,'#f6ebee',400),(5.3,70,'#f3e4ec',400)],4)

def snap(points):
    """Follow the reference channel within a narrow corridor around traced anchors."""
    route=[]
    for a,b in zip(points,points[1:]):
        p=np.asarray(a,dtype=float)
        q=np.asarray(b,dtype=float)
        xmin,xmax=max(0,min(a[0],b[0])-25),min(width-1,max(a[0],b[0])+25)
        ymin,ymax=max(0,min(a[1],b[1])-25),min(height-1,max(a[1],b[1])+25)
        local=snap_water[ymin:ymax+1,xmin:xmax+1]
        rows,cols=local.shape
        yy,xx=np.mgrid[ymin:ymax+1,xmin:xmax+1]
        d=q-p
        f=np.clip(((xx-p[0])*d[0]+(yy-p[1])*d[1])/np.dot(d,d),0,1)
        away=np.hypot(xx-(p[0]+f*d[0]),yy-(p[1]+f*d[1]))
        water_distance=ndi.distance_transform_edt(~local)
        cost=(1 + np.minimum(water_distance,13)*.8 + (away*.085)**1.6)
        ids=np.arange(rows*cols).reshape(rows,cols)
        origins=[]
        targets=[]
        weights=[]
        for dx,dy in DIRS:
            src=(slice(max(0,-dy),min(rows,rows-dy)),slice(max(0,-dx),min(cols,cols-dx)))
            dest=(slice(max(0,dy),min(rows,rows+dy)),slice(max(0,dx),min(cols,cols+dx)))
            origins.append(ids[src].ravel())
            targets.append(ids[dest].ravel())
            weights.append(((cost[src]+cost[dest])*.5*np.hypot(dx,dy)).ravel())
        graph=coo_matrix((np.concatenate(weights),(np.concatenate(origins),np.concatenate(targets))),shape=(rows*cols,rows*cols)).tocsr()
        aa=ids[a[1]-ymin,a[0]-xmin]
        bb=ids[b[1]-ymin,b[0]-xmin]
        _,predecessors=dijkstra(graph,indices=aa,return_predecessors=True)
        cur=bb
        segment=[]
        while cur != aa:
            j,i=np.divmod(cur,cols)
            segment.append((i+xmin,j+ymin))
            cur=predecessors[cur]
        route.extend([(a[0],a[1]),*reversed(segment)])
    return rdp(np.array(route,dtype=float),.95)

streams=[]
for line in (DIR/'rivers.txt').read_text(encoding='utf-8').splitlines():
    if not line.strip() or line.startswith('#'):
        continue
    name, coords = line.split('|')
    points=[tuple(map(int,p.split(','))) for p in coords.split()]
    traced=snap(points)
    streams.append((name,path(traced)))

art = DIR/'geometry.svg'
art.write_text('\n'.join([
    '<!-- Political tint and colored linework, traced and simplified as SVG geometry. -->',
    '<g class="region-wash">'+wash+'</g>',
    '<g class="old-linework">'+brown_paths+'</g>',
    '<g class="purple-border">'+boundary+'</g>',
    '<g class="inner-border">'+county_outline+'</g>',
    '<g class="coordinate-grid">'+paths(grid)+'</g>',
    '<g class="water-area">'+water_fill+'</g>',
    '<g class="minor-water">'+water_paths+'</g>',
    '<g id="named-rivers">'+'\n'.join('<path data-river="'+name+'" d="'+d+'"/>' for name,d in streams)+'</g>'
]), encoding='utf-8')
print('SVG sizes', *(len(s) for s in (wash,brown_paths,boundary,county_outline,water_paths)), '| traced channels', len(streams), '| grid lines',len(grid))
