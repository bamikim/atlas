import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { MaxRectsPacker } from 'maxrects-packer';
import JSZip from 'jszip';
import { saveAs } from 'file-saver';
import {
  UploadCloud, Download, Trash2, Image as ImageIcon,
  Settings2, Info, ZoomIn, ZoomOut, Layers, AlertTriangle,
  CheckCircle2, Package, FolderOpen, Save
} from 'lucide-react';
import './App.css';

// ─── Types ────────────────────────────────────────────────────────────────────

interface TrimData {
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface DropImage {
  id: string;
  name: string;
  url: string;
  origWidth: number;
  origHeight: number;
  element: HTMLImageElement;
  trimData?: TrimData; // Cached trim result
}

interface PackedRect {
  x: number;
  y: number;
  width: number;
  height: number;
  name: string;
  origName: string;
  origWidth: number;
  origHeight: number;
  trimOffsetX: number;
  trimOffsetY: number;
}

interface PackResult {
  rects: PackedRect[];
  atlasWidth: number;
  atlasHeight: number;
  efficiency: number;
  tpsheet: any;
  overflow: DropImage[];
}

type SortBy = 'none' | 'area' | 'width' | 'height' | 'name';

interface PackSettings {
  maxWidth: number;
  maxHeight: number;
  fixedSize: boolean;
  padding: number;
  border: number;
  powerOfTwo: boolean;
  square: boolean;
  trimTransparency: boolean;
  scale: number;
  sortBy: SortBy;
  atlasName: string;
  imageFileName: string;
  dataFileName: string;
  backgroundColor: string;
  exportPNG: boolean;
  exportTPSheet: boolean;
}

// ─── Pure helpers (module-level) ──────────────────────────────────────────────

function getTrimData(img: HTMLImageElement): TrimData {
  const offscreen = document.createElement('canvas');
  offscreen.width = img.naturalWidth;
  offscreen.height = img.naturalHeight;
  const ctx = offscreen.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  const { data } = ctx.getImageData(0, 0, offscreen.width, offscreen.height);

  let minX = offscreen.width, minY = offscreen.height, maxX = 0, maxY = 0;
  for (let y = 0; y < offscreen.height; y++) {
    for (let x = 0; x < offscreen.width; x++) {
      const alpha = data[(y * offscreen.width + x) * 4 + 3];
      if (alpha > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { canvas: offscreen, x: 0, y: 0, w: offscreen.width, h: offscreen.height };
  }

  const trimW = maxX - minX + 1;
  const trimH = maxY - minY + 1;
  const trimCanvas = document.createElement('canvas');
  trimCanvas.width = trimW;
  trimCanvas.height = trimH;
  trimCanvas.getContext('2d')!.drawImage(offscreen, minX, minY, trimW, trimH, 0, 0, trimW, trimH);
  
  return { canvas: trimCanvas, x: minX, y: minY, w: trimW, h: trimH };
}

function sortImages(imgs: DropImage[], sortBy: SortBy): DropImage[] {
  if (sortBy === 'none') return imgs;
  const sorted = [...imgs];
  if (sortBy === 'area') sorted.sort((a, b) => (b.origWidth * b.origHeight) - (a.origWidth * a.origHeight));
  else if (sortBy === 'width') sorted.sort((a, b) => b.origWidth - a.origWidth);
  else if (sortBy === 'height') sorted.sort((a, b) => b.origHeight - a.origHeight);
  else if (sortBy === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name));
  return sorted;
}

// ─── Main App ─────────────────────────────────────────────────────────────────

const DEFAULT_SETTINGS: PackSettings = {
  maxWidth: 2048,
  maxHeight: 2048,
  fixedSize: false,
  padding: 2,
  border: 0,
  powerOfTwo: true,
  square: false,
  trimTransparency: false,
  scale: 1,
  sortBy: 'area',
  atlasName: 'atlas',
  imageFileName: 'atlas.png',
  dataFileName: 'atlas.tpsheet',
  backgroundColor: 'transparent',
  exportPNG: true,
  exportTPSheet: true,
};

export default function App() {
  const [images, setImages] = useState<DropImage[]>([]);
  const [settings, setSettings] = useState<PackSettings>(DEFAULT_SETTINGS);
  const [isDragging, setIsDragging] = useState(false);
  const [packResult, setPackResult] = useState<PackResult | null>(null);
  const [zoom, setZoom] = useState(1);
  const [hoveredRect, setHoveredRect] = useState<PackedRect | null>(null);
  const [exporting, setExporting] = useState(false);
  const [activeTab, setActiveTab] = useState<'settings' | 'images'>('settings');

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const previewContainerRef = useRef<HTMLDivElement>(null);

  // ── Cleanup Helper ──
  const cleanupImages = (imgs: DropImage[]) => {
    imgs.forEach(img => URL.revokeObjectURL(img.url));
  };

  // Handle manual removal
  const removeImage = (id: string) => {
    setImages(prev => {
      const target = prev.find(i => i.id === id);
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter(i => i.id !== id);
    });
  };

  const clearAllImages = () => {
    cleanupImages(images);
    setImages([]);
  };

  // Clean up on unmount
  useEffect(() => {
    return () => cleanupImages(images);
  }, []);

  // ── Image loading ──
  const loadImages = useCallback(async (files: File[]) => {
    const newImages: DropImage[] = [];
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      const url = URL.createObjectURL(file);
      await new Promise<void>((resolve) => {
        const img = new Image();
        img.onload = () => {
          newImages.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
            name: file.name,
            url,
            origWidth: img.naturalWidth,
            origHeight: img.naturalHeight,
            element: img,
          });
          resolve();
        };
        img.onerror = () => {
          URL.revokeObjectURL(url);
          resolve();
        };
        img.src = url;
      });
    }
    setImages(prev => {
      const existingNames = new Set(prev.map(i => i.name));
      return [...prev, ...newImages.filter(i => !existingNames.has(i.name))];
    });
  }, []);

  const onDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    await loadImages(Array.from(e.dataTransfer.files));
  }, [loadImages]);

  // ── Packing Logic ──
  const packImages = useCallback(async () => {
    if (images.length === 0 || !canvasRef.current) {
      setPackResult(null);
      return;
    }

    const { scale, trimTransparency, sortBy, maxWidth, maxHeight, padding, border, powerOfTwo, square, backgroundColor, atlasName, fixedSize } = settings;
    const sorted = sortImages(images, sortBy);

    const inputs: any[] = sorted.map(img => {
      let drawCanvas: HTMLCanvasElement;
      let offsetX = 0, offsetY = 0, drawW = img.origWidth, drawH = img.origHeight;

      if (trimTransparency) {
        if (!img.trimData) {
          img.trimData = getTrimData(img.element);
        }
        drawCanvas = img.trimData.canvas;
        offsetX = img.trimData.x;
        offsetY = img.trimData.y;
        drawW = img.trimData.w;
        drawH = img.trimData.h;
      } else {
        drawCanvas = img.element as any;
      }

      const scaledW = Math.ceil(drawW * scale);
      const scaledH = Math.ceil(drawH * scale);

      return {
        width: scaledW,
        height: scaledH,
        data: { img, drawCanvas, offsetX, offsetY, drawW, drawH }
      };
    });

    const packer = new MaxRectsPacker(maxWidth, maxHeight, padding, {
      smart: !fixedSize, // If fixed size, don't shrink to fit content
      pot: powerOfTwo,
      square,
      allowRotation: false,
      tag: false,
      border
    });

    packer.addArray(inputs);

    if (packer.bins.length === 0) {
      setPackResult(null);
      return;
    }

    const bin = packer.bins[0];
    const atlasW = fixedSize ? maxWidth : bin.width;
    const atlasH = fixedSize ? maxHeight : bin.height;

    // Draw
    const canvas = canvasRef.current;
    canvas.width = atlasW;
    canvas.height = atlasH;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, atlasW, atlasH);

    if (backgroundColor !== 'transparent') {
      ctx.fillStyle = backgroundColor;
      ctx.fillRect(0, 0, atlasW, atlasH);
    }

    const rects: PackedRect[] = [];
    const packedIds = new Set();

    bin.rects.forEach((rect: any) => {
      const { img, drawCanvas, offsetX, offsetY } = rect.data;
      ctx.drawImage(drawCanvas, rect.x, rect.y, rect.width, rect.height);
      packedIds.add(img.id);
      rects.push({
        x: rect.x, y: rect.y, width: rect.width, height: rect.height,
        name: img.name, origName: img.name,
        origWidth: img.origWidth, origHeight: img.origHeight,
        trimOffsetX: offsetX, trimOffsetY: offsetY
      });
    });

    if (overlayRef.current) {
      overlayRef.current.width = atlasW;
      overlayRef.current.height = atlasH;
    }

    const overflow = images.filter(i => !packedIds.has(i.id));
    const efficiency = Math.round((rects.reduce((s, r) => s + r.width * r.height, 0) / (atlasW * atlasH)) * 100);

    const tpsheet = {
      frames: rects.reduce((acc, r) => {
        const sW = Math.ceil(r.origWidth * scale);
        const sH = Math.ceil(r.origHeight * scale);
        acc[r.name] = {
          frame: { x: r.x, y: r.y, w: r.width, h: r.height },
          rotated: false,
          trimmed: trimTransparency && (r.width < sW || r.height < sH),
          spriteSourceSize: { x: Math.ceil(r.trimOffsetX * scale), y: Math.ceil(r.trimOffsetY * scale), w: r.width, h: r.height },
          sourceSize: { w: sW, h: sH }
        };
        return acc;
      }, {} as any),
      meta: {
        app: 'Godot Atlas Packer', version: '1.0',
        image: settings.imageFileName,
        format: 'RGBA8888',
        size: { w: atlasW, h: atlasH }, scale: `${scale}`,
        smartupdate: `$TexturePacker:SmartUpdate:${Date.now()}$`
      }
    };

    setPackResult({ rects, atlasWidth: atlasW, atlasHeight: atlasH, efficiency, tpsheet, overflow });
  }, [images, settings]);

  useEffect(() => {
    packImages();
  }, [packImages]);

  // ── UI Logic (Hover, Export, Zoom) ──
  const drawOverlay = useCallback(() => {
    const overlay = overlayRef.current;
    if (!overlay || !packResult) return;
    const ctx = overlay.getContext('2d')!;
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    if (!hoveredRect) return;
    ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2 / zoom;
    ctx.fillRect(hoveredRect.x, hoveredRect.y, hoveredRect.width, hoveredRect.height);
    ctx.strokeRect(hoveredRect.x + 1/zoom, hoveredRect.y + 1/zoom, hoveredRect.width - 2/zoom, hoveredRect.height - 2/zoom);
    ctx.font = `${Math.max(10/zoom, 8)}px Inter, sans-serif`;
    ctx.fillStyle = '#38bdf8';
    ctx.fillText(hoveredRect.name.split('.')[0], hoveredRect.x + 4/zoom, hoveredRect.y + Math.max(10/zoom, 8) + 4/zoom);
  }, [hoveredRect, packResult, zoom]);

  useEffect(() => { drawOverlay(); }, [drawOverlay]);

  const handleOverlayMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!packResult || !overlayRef.current) return;
    const r = overlayRef.current.getBoundingClientRect();
    const mx = (e.clientX - r.left) * (overlayRef.current.width / r.width);
    const my = (e.clientY - r.top) * (overlayRef.current.height / r.height);
    setHoveredRect(packResult.rects.find(rect => mx >= rect.x && mx <= rect.x + rect.width && my >= rect.y && my <= rect.y + rect.height) ?? null);
  };

  // ── Project Save/Load ──
  const saveProject = async () => {
    const zip = new JSZip();
    // 1. Settings
    const projectData = {
      settings,
      imageMeta: images.map(img => ({ id: img.id, name: img.name }))
    };
    zip.file('project.json', JSON.stringify(projectData, null, 2));

    // 2. Images
    const imgFolder = zip.folder('images');
    if (imgFolder) {
      for (const img of images) {
        // We need to fetch the blob from the object URL to save the actual file data
        const blob = await fetch(img.url).then(r => r.blob());
        imgFolder.file(img.name, blob);
      }
    }

    const content = await zip.generateAsync({ type: 'blob' });
    if ('showSaveFilePicker' in window) {
      try {
        const handle = await (window as any).showSaveFilePicker({
          suggestedName: `${settings.atlasName}.atlasproj`,
          types: [{ description: 'Atlas Project', accept: { 'application/octet-stream': ['.atlasproj'] } }]
        });
        const writable = await handle.createWritable();
        await writable.write(content);
        await writable.close();
      } catch (err: any) {
        if (err.name !== 'AbortError') saveAs(content, `${settings.atlasName}.atlasproj`);
      }
    } else {
      saveAs(content, `${settings.atlasName}.atlasproj`);
    }
  };

  const loadProject = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const zip = await JSZip.loadAsync(file);
      const projectFile = zip.file('project.json');
      if (!projectFile) throw new Error('Invalid project file');

      const projectData = JSON.parse(await projectFile.async('string'));
      
      // Cleanup existing
      cleanupImages(images);
      
      const restoredImages: DropImage[] = [];
      const imgFolder = zip.folder('images');
      
      if (imgFolder) {
        for (const meta of projectData.imageMeta) {
          const imgFile = imgFolder.file(meta.name);
          if (imgFile) {
            const blob = await imgFile.async('blob');
            const url = URL.createObjectURL(blob);
            await new Promise<void>((resolve) => {
              const img = new Image();
              img.onload = () => {
                restoredImages.push({
                  id: meta.id,
                  name: meta.name,
                  url,
                  origWidth: img.naturalWidth,
                  origHeight: img.naturalHeight,
                  element: img,
                });
                resolve();
              };
              img.src = url;
            });
          }
        }
      }

      setSettings(projectData.settings);
      setImages(restoredImages);
      setActiveTab('images');
    } catch (err) {
      console.error('Failed to load project:', err);
      alert('Failed to load project file.');
    } finally {
      e.target.value = '';
    }
  };

  const handleExport = async () => {
    if (!canvasRef.current || !packResult) return;
    setExporting(true);
    try {
      // 1. Export PNG
      if (settings.exportPNG) {
        const blob = await new Promise<Blob | null>(res => canvasRef.current!.toBlob(res, 'image/png'));
        if (blob) {
          if ('showSaveFilePicker' in window) {
            try {
              const handle = await (window as any).showSaveFilePicker({
                suggestedName: settings.imageFileName,
                types: [{ description: 'PNG Image', accept: { 'image/png': ['.png'] } }]
              });
              const writable = await handle.createWritable();
              await writable.write(blob);
              await writable.close();
            } catch (err: any) {
              if (err.name !== 'AbortError') saveAs(blob, settings.imageFileName);
            }
          } else {
            saveAs(blob, settings.imageFileName);
          }
        }
      }

      // 2. Export TPSheet
      if (settings.exportTPSheet) {
        const json = JSON.stringify(packResult.tpsheet, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        if ('showSaveFilePicker' in window) {
          try {
            const handle = await (window as any).showSaveFilePicker({
              suggestedName: settings.dataFileName,
              types: [{ description: 'TexturePacker Data', accept: { 'application/json': ['.tpsheet'] } }]
            });
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
          } catch (err: any) {
            if (err.name !== 'AbortError') saveAs(blob, settings.dataFileName);
          }
        } else {
          saveAs(blob, settings.dataFileName);
        }
      }
    } finally { setExporting(false); }
  };

  // ── UI Styles ──
  const S = (extra: React.CSSProperties = {}): React.CSSProperties => ({
    width: '100%', background: '#1e293b', border: '1px solid #334155', borderRadius: '6px',
    padding: '9px 12px', color: '#f8fafc', fontSize: '13px', outline: 'none', fontFamily: 'Inter, sans-serif', ...extra
  });

  const labelStyle: React.CSSProperties = { display: 'block', fontSize: '11px', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '5px', fontWeight: 600 };

  const toggle = (label: string, key: keyof PackSettings) => (
    <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', marginBottom: '12px', userSelect: 'none' }}>
      <div onClick={() => setSettings(s => ({ ...s, [key]: !s[key] }))} style={{ width: '36px', height: '20px', borderRadius: '10px', position: 'relative', background: settings[key] ? '#38bdf8' : '#334155', transition: 'background 0.2s' }}>
        <div style={{ position: 'absolute', top: '2px', left: settings[key] ? '18px' : '2px', width: '16px', height: '16px', borderRadius: '50%', background: '#f8fafc', transition: 'left 0.2s' }} />
      </div>
      <span style={{ fontSize: '13px', color: '#cbd5e1' }}>{label}</span>
    </label>
  );

  return (
    <div className="app-layout">
      <aside className="sidebar">
        <div className="sidebar-header">
          <div className="logo"><Package size={22} /><div><div className="logo-title">Atlas Packer</div><div className="logo-sub">for Godot Engine</div></div></div>
          <div className="project-actions">
            <button className="project-btn" title="Save Project" onClick={saveProject}><Save size={14} /></button>
            <label className="project-btn" title="Open Project">
              <FolderOpen size={14} />
              <input type="file" accept=".atlasproj" style={{ display: 'none' }} onChange={loadProject} />
            </label>
          </div>
        </div>
        <div style={{ padding: '16px 20px 0' }}>
          <div style={{ marginBottom: '14px' }}><label style={labelStyle}>Image Filename</label>
            <input style={S()} value={settings.imageFileName} onChange={e => setSettings(s => ({ ...s, imageFileName: e.target.value }))} />
          </div>
          <div style={{ marginBottom: '14px' }}><label style={labelStyle}>Data Filename (.tpsheet)</label>
            <input style={S()} value={settings.dataFileName} onChange={e => setSettings(s => ({ ...s, dataFileName: e.target.value }))} />
          </div>
        </div>
        <div className="tabs">
          <button className={`tab ${activeTab === 'settings' ? 'active' : ''}`} onClick={() => setActiveTab('settings')}><Settings2 size={14} /> Settings</button>
          <button className={`tab ${activeTab === 'images' ? 'active' : ''}`} onClick={() => setActiveTab('images')}><ImageIcon size={14} /> Images ({images.length})</button>
        </div>
        <div className="sidebar-body">
          {activeTab === 'settings' ? (
            <>
              <div className="section-label">Canvas</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '14px' }}>
                <div><label style={labelStyle}>Max W</label><input type="number" style={S()} value={settings.maxWidth} onChange={e => setSettings(s => ({ ...s, maxWidth: +e.target.value }))} /></div>
                <div><label style={labelStyle}>Max H</label><input type="number" style={S()} value={settings.maxHeight} onChange={e => setSettings(s => ({ ...s, maxHeight: +e.target.value }))} /></div>
              </div>
              
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '8px' }}>
                <span style={{ ...labelStyle, width: '100%', marginBottom: '2px' }}>Presets</span>
                {[512, 1024, 2048, 4096].map(n => (
                  <button key={n} className="preset-btn" 
                    style={{ background: settings.maxWidth === n && settings.maxHeight === n ? '#38bdf8' : '#1e293b', color: settings.maxWidth === n && settings.maxHeight === n ? '#0f172a' : '#94a3b8' }} 
                    onClick={() => setSettings(s => ({ ...s, maxWidth: n, maxHeight: n }))}>
                    {n}
                  </button>
                ))}
                <button className="preset-btn" onClick={() => setSettings(s => ({ ...s, maxWidth: 2048, maxHeight: 1024 }))}>2Kx1K</button>
                <button className="preset-btn" onClick={() => setSettings(s => ({ ...s, maxWidth: 1024, maxHeight: 2048 }))}>1Kx2K</button>
              </div>

              {toggle('Fixed Canvas Size', 'fixedSize')}
              {toggle('Power of Two', 'powerOfTwo')}
              {toggle('Force Square', 'square')}
              <div className="section-label">Spacing</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '14px' }}>
                <div><label style={labelStyle}>Padding</label><input type="number" style={S()} value={settings.padding} onChange={e => setSettings(s => ({ ...s, padding: +e.target.value }))} /></div>
                <div><label style={labelStyle}>Border</label><input type="number" style={S()} value={settings.border} onChange={e => setSettings(s => ({ ...s, border: +e.target.value }))} /></div>
              </div>
              <div className="section-label">Sprites</div>
              {toggle('Trim Transparency', 'trimTransparency')}
              <div style={{ marginBottom: '14px' }}><label style={labelStyle}>Scale</label>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}><input type="range" min="0.1" max="2" step="0.1" value={settings.scale} style={{ flex: 1, accentColor: '#38bdf8' }} onChange={e => setSettings(s => ({ ...s, scale: +e.target.value }))} /><span style={{ fontSize: '13px', color: '#e2e8f0', minWidth: '36px', textAlign: 'right' }}>{settings.scale}x</span></div>
              </div>
              <div style={{ marginBottom: '14px' }}><label style={labelStyle}>Sort By</label>
                <select style={S()} value={settings.sortBy} onChange={e => setSettings(s => ({ ...s, sortBy: e.target.value as SortBy }))}><option value="area">Area</option><option value="width">Width</option><option value="height">Height</option><option value="name">Name</option><option value="none">None</option></select>
              </div>
              <div className="section-label">Background</div>
              <div style={{ display: 'flex', gap: '8px', marginBottom: '14px', alignItems: 'center' }}>
                <button className={`bg-btn ${settings.backgroundColor === 'transparent' ? 'active' : ''}`} onClick={() => setSettings(s => ({ ...s, backgroundColor: 'transparent' }))}>Transparent</button>
                <input type="color" value={settings.backgroundColor === 'transparent' ? '#000000' : settings.backgroundColor} style={{ width: '32px', height: '28px', border: 'none', cursor: 'pointer', background: 'none' }} onChange={e => setSettings(s => ({ ...s, backgroundColor: e.target.value }))} />
              </div>
              <div className="section-label">Export</div>
              {toggle('Export PNG', 'exportPNG')}
              {toggle('Export .tpsheet', 'exportTPSheet')}
            </>
          ) : (
            <>
              <label className="add-images-btn"><UploadCloud size={16} />Add Images<input type="file" multiple accept="image/*" onChange={e => e.target.files && loadImages(Array.from(e.target.files))} style={{ display: 'none' }} /></label>
              {images.length > 0 && <button className="clear-btn" onClick={clearAllImages}><Trash2 size={12} /> Clear All</button>}
              <div className="image-list">
                {images.map(img => (
                  <div key={img.id} className="image-item">
                    <div className="image-thumb" style={{ backgroundImage: `url(${img.url})` }} />
                    <div className="image-info"><div className="image-name">{img.name}</div><div className="image-size">{img.origWidth}×{img.origHeight}</div></div>
                    <button className="remove-btn" onClick={() => removeImage(img.id)}><Trash2 size={13} /></button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
        <div className="sidebar-footer">
          {packResult && <div className="stat-row"><div className="stat"><span className="stat-label">Size</span><span className="stat-val">{packResult.atlasWidth}×{packResult.atlasHeight}</span></div><div className="stat"><span className="stat-label">Usage</span><span className="stat-val">{packResult.efficiency}%</span></div></div>}
          {packResult?.overflow.length ? <div className="overflow-warn"><AlertTriangle size={13} /> {packResult.overflow.length} sprites missed.</div> : null}
          <button className="export-btn" disabled={!packResult || exporting} onClick={handleExport}>{exporting ? <span className="spinner" /> : <Download size={16} />} Export Atlas</button>
        </div>
      </aside>
      <main className={`canvas-area ${isDragging ? 'drag-active' : ''}`} onDragOver={e => { e.preventDefault(); setIsDragging(true); }} onDragLeave={() => setIsDragging(false)} onDrop={onDrop}>
        {images.length === 0 ? (
          <div className="empty-state"><div className="empty-icon"><Layers size={52} /></div><h2>Drop sprites here</h2><p>Drag and drop images here to start packing.</p></div>
        ) : (
          <>
            <div className="canvas-toolbar">
              <div className="toolbar-left">{packResult && <><CheckCircle2 size={14} color="#4ade80" /><span style={{ fontSize: '12px', color: '#94a3b8' }}>{packResult.rects.length} sprites</span></>}</div>
              <div className="toolbar-right">
                <button className="zoom-btn" onClick={() => setZoom(z => Math.max(0.1, z - 0.25))}><ZoomOut size={15} /></button>
                <span className="zoom-level">{Math.round(zoom * 100)}%</span>
                <button className="zoom-btn" onClick={() => setZoom(z => Math.min(8, z + 0.25))}><ZoomIn size={15} /></button>
              </div>
            </div>
            <div className="canvas-viewport" ref={previewContainerRef}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '40px', paddingBottom: '100px' }}>
                {/* Main Atlas Canvas */}
                <div style={{ width: `${(packResult?.atlasWidth ?? 0) * zoom}px`, height: `${(packResult?.atlasHeight ?? 0) * zoom}px`, position: 'relative', flexShrink: 0 }}>
                  <div style={{ position: 'absolute', top: 0, left: 0, transformOrigin: 'top left', transform: `scale(${zoom})`, lineHeight: 0, boxShadow: '0 8px 40px rgba(0,0,0,0.6)' }}>
                    <canvas ref={canvasRef} style={{ display: 'block', imageRendering: 'pixelated' }} />
                    <canvas ref={overlayRef} style={{ position: 'absolute', inset: 0, cursor: 'crosshair', imageRendering: 'pixelated' }} onMouseMove={handleOverlayMouseMove} onMouseLeave={() => setHoveredRect(null)} />
                  </div>
                </div>

                {/* Overflow / Unpacked Sprites */}
                {(packResult?.overflow && packResult.overflow.length > 0) && (
                  <div className="overflow-visual-section">
                    <div className="overflow-title"><AlertTriangle size={16} color="#f87171" /> Unpacked Sprites ({packResult.overflow.length})</div>
                    <div className="overflow-grid" style={{ transform: `scale(${zoom})`, transformOrigin: 'top left' }}>
                      {packResult.overflow.map(img => (
                        <div key={img.id} className="overflow-sprite-box" title={img.name}>
                          <img src={img.url} alt={img.name} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
