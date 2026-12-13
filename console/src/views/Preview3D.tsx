// A cooked node's geometry in three.js, from its cache file (/api/geometry: nothing is cooked to show it). Drawn on
// demand (when the view moves), never in a loop, so an idle preview costs nothing.
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Action, Icon, Spinner } from '../components/ui';
import { bytes, count } from '../lib/format';

import { parsePack, type Header } from '../lib/pack';
import { apiFetch } from '../lib/api';
export { parsePack };

// heights to a quiet ramp from the palette's ground to its ink, for geometry without colours of its own
function rampColors(P: Float32Array, b: number[]) {
  const c = new Float32Array(P.length), lo = b[1], span = Math.max(1e-9, b[4] - b[1]);
  const a = [0.30, 0.36, 0.33], m = [0.55, 0.66, 0.61], z = [0.78, 0.80, 0.75];
  for (let i = 0; i < P.length; i += 3) {
    const t = (P[i + 1] - lo) / span, u = t < 0.5 ? t * 2 : (t - 0.5) * 2, A = t < 0.5 ? a : m, B = t < 0.5 ? m : z;
    c[i] = A[0] + (B[0] - A[0]) * u; c[i + 1] = A[1] + (B[1] - A[1]) * u; c[i + 2] = A[2] + (B[2] - A[2]) * u;
  }
  return c;
}

export default function Preview3D({ dir, scene, node, nodeKey, state, onCook, cookCli }: { dir: string; scene: string; node: string; nodeKey: string; state: string; onCook: () => void; cookCli: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<{ header: Header; bytes: number } | null>(null);
  const [err, setErr] = useState<{ code: string; message: string; hint?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [wire, setWire] = useState(false);
  const api = useRef<{ setWire: (w: boolean) => void; reset: () => void } | null>(null);

  useEffect(() => {
    let disposed = false;
    const el = host.current!;
    setLoading(true); setErr(null); setInfo(null);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setClearColor(new THREE.Color('#111614'));
    el.appendChild(renderer.domElement);
    renderer.domElement.setAttribute('role', 'img');
    renderer.domElement.setAttribute('aria-label', `A 3D view of ${node}: drag to turn it, scroll to zoom`);
    const scene3 = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1e6);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    scene3.add(new THREE.HemisphereLight(0xe3e2da, 0x1f2725, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(1, 2, 1.4); scene3.add(sun);
    const draw = () => { if (!disposed) renderer.render(scene3, camera); };
    const size = () => { const r = el.getBoundingClientRect(); renderer.setSize(r.width, r.height, false); camera.aspect = r.width / Math.max(1, r.height); camera.updateProjectionMatrix(); draw(); };
    const ro = new ResizeObserver(size); ro.observe(el);
    controls.addEventListener('change', draw);
    const mats: THREE.Material[] = [];
    let home = () => {};
    apiFetch(`/api/geometry?dir=${encodeURIComponent(dir)}&scene=${encodeURIComponent(scene)}&key=${nodeKey}`)
      .then(async r => {
        if (!r.ok) { const j = await r.json().catch(() => null); throw j?.error ?? { code: `http_${r.status}`, message: r.statusText }; }
        return { buf: await r.arrayBuffer(), bytes: Number(r.headers.get('x-daedala-bytes') ?? 0) };
      })
      .then(({ buf, bytes: fileBytes }) => {
        if (disposed) return;
        const { header, positions, colors, tris, lines } = parsePack(buf);
        const b = header.bounds, center = new THREE.Vector3((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2), radius = Math.max(1e-3, Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(colors ?? rampColors(positions, b), 3));
        if (tris?.length) {
          const g = geo.clone(); g.setIndex(new THREE.BufferAttribute(tris, 1)); g.computeVertexNormals();
          const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide, flatShading: header.tris < 200000 });
          mats.push(m); scene3.add(new THREE.Mesh(g, m));
        }
        if (lines?.length) {
          const g = geo.clone(); g.setIndex(new THREE.BufferAttribute(lines, 1));
          const m = new THREE.LineBasicMaterial({ color: 0x9fc7b8 }); mats.push(m); scene3.add(new THREE.LineSegments(g, m));
        }
        if (!tris?.length && !lines?.length && positions.length) {
          const m = new THREE.PointsMaterial({ size: radius / 160, vertexColors: true }); mats.push(m); scene3.add(new THREE.Points(geo, m));
        }
        const grid = new THREE.GridHelper(radius * 4, 20, 0x3a4441, 0x262e2c); grid.position.set(center.x, b[1], center.z); scene3.add(grid);
        home = () => { camera.position.set(center.x + radius * 1.6, center.y + radius * 1.1, center.z + radius * 1.9); camera.near = radius / 200; camera.far = radius * 200; camera.updateProjectionMatrix(); controls.target.copy(center); controls.update(); draw(); };
        home();
        api.current = { setWire: w => { for (const m of mats) if ('wireframe' in m) (m as THREE.MeshStandardMaterial).wireframe = w; draw(); }, reset: home };
        setInfo({ header, bytes: fileBytes }); setLoading(false); size();
      })
      .catch(e => { if (!disposed) { setErr(e?.code ? e : { code: 'preview_failed', message: String(e?.message ?? e) }); setLoading(false); } });
    return () => { disposed = true; ro.disconnect(); controls.dispose(); scene3.traverse(o => { const m = o as THREE.Mesh; m.geometry?.dispose?.(); }); for (const m of mats) m.dispose(); renderer.dispose(); renderer.domElement.remove(); api.current = null; };
  }, [dir, scene, nodeKey, node]);

  useEffect(() => { api.current?.setWire(wire); }, [wire]);
  const h = info?.header;
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div className="preview3d" ref={host}>
        {loading && <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}><Spinner label="Reading the cache file" /></div>}
        {info && <div className="ctl">
          <button type="button" className="icon-btn" aria-pressed={wire} onClick={() => setWire(w => !w)} aria-label="Wireframe" title="Wireframe"><Icon name="layers" /></button>
          <button type="button" className="icon-btn" onClick={() => api.current?.reset()} aria-label="Reset the view" title="Reset the view"><Icon name="rotate-ccw" /></button>
        </div>}
        {h && <div className="over">{count(h.points)} points{h.tris ? `, ${count(h.tris)} triangles` : ''}{h.lines ? `, ${count(h.lines)} segments` : ''}</div>}
      </div>
      {err && (err.code === 'not_cooked' ? (
        <div className="note warn"><Icon name="triangle-alert" /><div style={{ display: 'grid', gap: 8 }}><span>{state === 'memory' ? 'This op keeps its result in memory only, so there is no cache file to show.' : 'This node has not been cooked with its current settings.'}</span>{state !== 'memory' && <Action kind="primary" icon="play" onClick={onCook} cli={cookCli}>Cook it</Action>}</div></div>
      ) : <div className="note bad"><Icon name="circle-alert" /><div>{err.message}{err.hint ? <span className="hint"> {err.hint}</span> : null}</div></div>)}
      {h && <p className="hint">From the cache file ({bytes(info!.bytes)}): drag to turn, scroll to zoom, right-drag to pan.{h.frame ? ` The last of ${h.frame.of} frames.` : ''}{h.notes.length ? ` ${h.notes.join('; ')}.` : ''}</p>}
    </div>
  );
}
