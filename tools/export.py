import numpy as np, glob, json, os
D=np.load('tools/region.npz'); Z=D['Z']; S=D['S']; x0=float(D['x0']); y1=float(D['y1'])
r,cc,N=1300,1780,101
P=Z[r:r+N,cc:cc+N].astype(np.float64)
# recompute slope on patch with central differences (edges one-sided)
gy,gx=np.gradient(P,3.0,3.0)
SP=np.degrees(np.arctan(np.hypot(gx,gy)))
cx=x0+(cc+50)*3; cy=y1-(r+50)*3
R=1737400.0
def ll(x,y):
    rho=np.hypot(x,y); return np.degrees(2*np.arctan(rho/(2*R)))-90, np.degrees(np.arctan2(x,y))%360
lat,lon=ll(cx,cy)
# mesa check
B='/cursor/stores/store-5370d9a7-dcf6-477f-8a1f-40dc473816a0/mons-mouton-terrain-base/mesa_10m_tiles/'
on=[]
for f in glob.glob(B+'mesa_10m_*.npz'):
    z=np.load(f); xs=z['xs']; ys=z['ys']
    if xs[0]-5<=cx<=xs[-1]+5 and ys[-1]-5<=cy<=ys[0]+5:
        i=int(np.argmin(abs(ys-cy))); j=int(np.argmin(abs(xs-cx)))
        on.append((f.split('/')[-1], bool(z['mesa_mask'][i,j]), float(z['z'][i,j])))
c=50; yy,xx=np.mgrid[0:N,0:N]; dist=np.hypot(yy-c,xx-c)*3
ng=SP>15
# nearest nogo from center
dn=dist[ng].min() if ng.any() else None
meta=dict(
  name='Mons Mouton summit mesa — 300 m x 300 m LROC NAC patch',
  source='ASU LROC PDS RDR NAC_DTM_NOBILE04 (3.0 m/px)',
  source_url='https://pds.lroc.im-ldi.com/data/LRO-L-LROC-5-RDR-V1.0/LROLRC_2001/DATA/SDP/NAC_DTM/NOBILE04/NAC_DTM_NOBILE04.TIF',
  coordinate_system='Lunar South Polar Stereographic (MOON_ME / DE421, R=1737400 m)',
  pure_terrain_only=True, corridor_planned=False,
  grid=dict(rows=N, cols=N, cell_m=3.0, width_m=300.0, height_m=300.0, row_order='north to south (row 0 = north edge)', col_order='west to east'),
  center=dict(sps_x_m=cx, sps_y_m=cy, lat_deg=round(float(lat),5), lon_deg=round(float(lon),5)),
  elevation_m_moon_me=dict(min=round(float(P.min()),2), max=round(float(P.max()),2), median=round(float(np.median(P)),2)),
  slope_deg=dict(min=round(float(SP.min()),2), median=round(float(np.median(SP)),2), max=round(float(SP.max()),2),
     center_max_within_12m=round(float(SP[c-4:c+5,c-4:c+5].max()),2),
     pct_go_le15=round(float((SP<=15).mean()*100),2), pct_nogo_gt15=round(float(ng.mean()*100),2),
     pct_caution_12_15=round(float(((SP>12)&(SP<=15)).mean()*100),2),
     nearest_nogo_from_center_m=round(float(dn),1)),
  on_mesa_mask=on,
  touchdown=dict(row=c, col=c, note='rover spawn at patch center; not drawn in scene'),
)
# elevation relative to center for float precision, plus absolute
out=dict(meta=meta, elev_m=[round(float(v),2) for v in P.ravel()], slope_deg=[round(float(v),1) for v in SP.ravel()])
os.makedirs('public',exist_ok=True)
json.dump(out, open('public/terrain.json','w'), separators=(',',':'))
print(json.dumps(meta,indent=1)); print('bytes', os.path.getsize('public/terrain.json'))
# preview hillshade
try:
    from PIL import Image
    az,alt=np.radians(315),np.radians(8)
    nz=1/np.sqrt(gx**2+gy**2+1)
    hs=(np.sin(alt)*nz + np.cos(alt)*((-gx)*np.cos(az)+ (gy)*np.sin(az)))
    hs=np.clip(hs,0,1)
    img=np.stack([hs*255]*3,-1).astype(np.uint8)
    img[ng]=[220,40,40]
    Image.fromarray(img).resize((404,404),Image.NEAREST).save('tools/patch_preview.png')
except Exception as e: print('pil',e)
