import * as THREE from 'three';
import { TDSLoader } from './vendor/TDSLoader.js';
import { ARENA, HULLS, TURRETS, wrapAngle, dirFromAngle, clamp } from './shared/sim.js';

const TEAM_COLORS = [0x3c86d8, 0xd9533c];
const TEAM_ACCENTS = [0xa8d6ff, 0xffc19c];
// Light tints multiplied over the grayscale archive textures (lightmap x details)
const TEAM_TINTS = [0x8fc2ff, 0xffa084];
// Tank paints baked over the lightmap base only (details overlay untouched)
const TEAM_PAINTS = ['#3a7bd5', '#d8402a'];

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function groundTexture() {
  const c = makeCanvas(1024, 768), g = c.getContext('2d');
  const W = c.width, H = c.height;
  g.fillStyle = '#c2a77b';
  g.fillRect(0, 0, W, H);
  // Sand noise
  for (let i = 0; i < 14000; i++) {
    const x = Math.random() * W, y = Math.random() * H;
    const s = 1 + Math.random() * 3;
    g.fillStyle = Math.random() < 0.5 ? 'rgba(255,240,205,0.16)' : 'rgba(90,68,42,0.13)';
    g.fillRect(x, y, s, s);
  }
  // Arena concrete floor
  const ax = W * 0.0926, ay = H * 0.119, aw = W * 0.8148, ah = H * 0.762;
  const grad = g.createLinearGradient(0, ay, 0, ay + ah);
  grad.addColorStop(0, '#9e9276');
  grad.addColorStop(0.5, '#ae9f80');
  grad.addColorStop(1, '#95886c');
  g.fillStyle = grad;
  g.fillRect(ax, ay, aw, ah);
  // Concrete slabs
  g.strokeStyle = 'rgba(60,52,38,0.28)';
  g.lineWidth = 2;
  for (let x = ax; x <= ax + aw; x += 64) {
    g.beginPath(); g.moveTo(x, ay); g.lineTo(x, ay + ah); g.stroke();
  }
  for (let y = ay; y <= ay + ah; y += 64) {
    g.beginPath(); g.moveTo(ax, y); g.lineTo(ax + aw, y); g.stroke();
  }
  // Floor grime
  for (let i = 0; i < 3200; i++) {
    const x = ax + Math.random() * aw, y = ay + Math.random() * ah;
    g.fillStyle = Math.random() < 0.5 ? 'rgba(40,35,24,0.11)' : 'rgba(255,245,215,0.09)';
    g.fillRect(x, y, 2 + Math.random() * 6, 1 + Math.random() * 3);
  }
  // Painted arena border
  g.strokeStyle = 'rgba(235,222,178,0.55)';
  g.lineWidth = 5;
  g.strokeRect(ax + 16, ay + 16, aw - 32, ah - 32);
  // Center circle & stencil
  const cx = W / 2, cy = H / 2;
  g.strokeStyle = 'rgba(240,225,180,0.35)';
  g.lineWidth = 6;
  g.beginPath(); g.arc(cx, cy, 72, 0, Math.PI * 2); g.stroke();
  g.beginPath(); g.arc(cx, cy, 56, 0, Math.PI * 2); g.stroke();
  g.fillStyle = 'rgba(60,52,38,0.22)';
  g.font = '900 44px "Trebuchet MS", Arial';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('2009', cx, cy);
  // Spawn pads
  for (const sx of [ax + 68, ax + aw - 68]) {
    g.strokeStyle = 'rgba(240,225,180,0.45)';
    g.lineWidth = 4;
    g.beginPath(); g.arc(sx, cy, 32, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.moveTo(sx - 20, cy); g.lineTo(sx + 20, cy); g.stroke();
  }
  // Hazard corners
  g.save();
  g.fillStyle = 'rgba(210,155,45,0.45)';
  for (let k = 0; k < 4; k++) {
    const xx = k % 2 ? ax + aw - 60 : ax + 12;
    const yy = k < 2 ? ay + 12 : ay + ah - 60;
    g.fillRect(xx, yy, 48, 48);
  }
  g.restore();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function concreteTexture(crate = false) {
  const c = makeCanvas(256, 256), g = c.getContext('2d');
  g.fillStyle = crate ? '#8a6e46' : '#8d8a7a';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 4500; i++) {
    g.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.11)';
    g.fillRect(Math.random() * 256, Math.random() * 256, 2 + Math.random() * 4, 2);
  }
  if (crate) {
    g.strokeStyle = '#5c4529'; g.lineWidth = 14;
    g.strokeRect(10, 10, 236, 236);
    g.lineWidth = 11;
    g.beginPath(); g.moveTo(18, 18); g.lineTo(238, 238); g.moveTo(238, 18); g.lineTo(18, 238); g.stroke();
    g.fillStyle = '#b9ae82';
    for (const [x, y] of [[18, 18], [238, 18], [18, 238], [238, 238]]) {
      g.beginPath(); g.arc(x, y, 5, 0, Math.PI * 2); g.fill();
    }
  } else {
    g.strokeStyle = 'rgba(40,38,30,0.35)'; g.lineWidth = 4;
    g.strokeRect(6, 6, 244, 244);
    g.beginPath(); g.moveTo(0, 128); g.lineTo(256, 128); g.stroke();
    g.fillStyle = '#5a5748';
    for (const [x, y] of [[18, 18], [238, 18], [18, 238], [238, 238], [18, 128], [238, 128]]) {
      g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function hazardTexture() {
  const c = makeCanvas(256, 64), g = c.getContext('2d');
  g.fillStyle = '#d8a434'; g.fillRect(0, 0, 256, 64);
  g.fillStyle = '#2a2619';
  for (let x = -64; x < 320; x += 44) {
    g.beginPath();
    g.moveTo(x, 0); g.lineTo(x + 22, 0); g.lineTo(x + 54, 64); g.lineTo(x + 32, 64);
    g.closePath(); g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

function smokeTexture() {
  // Irregular soft puff: overlapping blotches, eroded edges — a dust sprite,
  // not a hard ball. Used for track dust with normal blending.
  const c = makeCanvas(128, 128), g = c.getContext('2d');
  const base = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  base.addColorStop(0, 'rgba(255,255,255,0.55)');
  base.addColorStop(0.55, 'rgba(255,255,255,0.28)');
  base.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = base; g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 46; i++) {
    const a = Math.random() * Math.PI * 2, r = Math.random() * 44;
    const x = 64 + Math.cos(a) * r, y = 64 + Math.sin(a) * r * 0.82;
    const rad = 8 + Math.random() * 20;
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    const al = 0.05 + Math.random() * 0.10;
    gr.addColorStop(0, 'rgba(255,255,255,' + al + ')');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
  }
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 22; i++) {
    const a = Math.random() * Math.PI * 2, r = 34 + Math.random() * 26;
    const x = 64 + Math.cos(a) * r, y = 64 + Math.sin(a) * r * 0.82;
    const rad = 6 + Math.random() * 16;
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, 'rgba(0,0,0,' + (0.25 + Math.random() * 0.4) + ')');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
  }
  g.globalCompositeOperation = 'source-over';
  return new THREE.CanvasTexture(c);
}

function glowTexture() {
  const c = makeCanvas(64, 64), g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,225,150,0.85)');
  grad.addColorStop(0.6, 'rgba(255,130,40,0.28)');
  grad.addColorStop(1, 'rgba(255,100,20,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// ---------------------------------------------------------------------------
// Old Tanki Flash archive models (public/models/<name>/object.3ds).
// The .3ds files are Z-up with the barrel/front toward +Y; we rotate them to
// Three.js Y-up with forward = +Z, then normalize size and pivot.
// Textures: details.png (transparent overlay with tracks/grilles/red
// railgun parts in original PNG colors) drawn over lightmap.jpg (the
// grayscale shaded metal base). No team tint is applied.
// ---------------------------------------------------------------------------
function makeTreadTexture() {
  const c = makeCanvas(128, 64), g = c.getContext('2d');
  g.fillStyle = '#141518';
  g.fillRect(0, 0, 128, 64);
  for (let x = 0; x < 128; x += 16) {
    g.fillStyle = '#33363c'; g.fillRect(x + 2, 5, 10, 54);
    g.fillStyle = '#4a4e56'; g.fillRect(x + 2, 5, 10, 5);
    g.fillStyle = '#0a0b0c'; g.fillRect(x + 12, 5, 2, 54);
  }
  g.fillStyle = '#22242a'; g.fillRect(0, 28, 128, 8);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(9, 1);
  return tex;
}

async function loadModelImages(dir) {
  const texLoader = new THREE.TextureLoader();
  const [light, details] = await Promise.all([
    texLoader.loadAsync(`models/${dir}/lightmap.jpg`),
    texLoader.loadAsync(`models/${dir}/details.png`),
  ]);
  return { light: light.image, details: details.image };
}

// Layer order: lightmap (shaded metal base) -> paint tint (multiply, base
// only) -> details overlay at full PNG color (source-over, never tinted).
function bakeTankTexture(images, paintHex = null) {
  const c = document.createElement('canvas');
  c.width = images.light.width;
  c.height = images.light.height;
  const g = c.getContext('2d');
  g.drawImage(images.light, 0, 0);
  if (paintHex) {
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = paintHex;
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = 'source-over';
  }
  g.drawImage(images.details, 0, 0, c.width, c.height);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const paintedTexCache = new Map();
function paintedTankTexture(tpl, paintHex) {
  const key = `${tpl.dir}|${paintHex}`;
  if (!paintedTexCache.has(key)) paintedTexCache.set(key, bakeTankTexture(tpl.images, paintHex));
  return paintedTexCache.get(key);
}

async function prepareModelTemplate(dir, mainName, helperNames, targetLength, pivotFromRear = null) {
  const loader = new TDSLoader();
  loader.readMap = () => new THREE.Texture(); // archive textures are wired manually below
  const loaded = await loader.loadAsync(`models/${dir}/object.3ds`);

  let mainMesh = null;
  const helpers = {};
  loaded.traverse(o => {
    if (!o.isMesh) return;
    if (o.name === mainName) mainMesh = o;
    if (helperNames.includes(o.name)) {
      helpers[o.name] = o;
      o.visible = false;
    }
  });
  if (!mainMesh) throw new Error(`Main mesh "${mainName}" not found in ${dir}/object.3ds`);

  const images = await loadModelImages(dir);
  const tex = bakeTankTexture(images);
  mainMesh.geometry.clearGroups();
  mainMesh.material = new THREE.MeshStandardMaterial({
    map: tex, roughness: 0.58, metalness: 0.32,
  });

  // Raw 3ds axes: x = width, y = length (front +Y), z = up.
  // Loaded group: rotation.x=-90° (z up -> y up, +Y front -> -Z), then
  // rotation.y=180° (front -> +Z to match the game convention).
  const converted = new THREE.Group();
  loaded.rotation.x = -Math.PI / 2;
  converted.add(loaded);
  converted.rotation.y = Math.PI;
  converted.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(mainMesh);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());

  const outer = new THREE.Group();
  outer.add(converted);
  let shiftZ = -center.z;
  if (pivotFromRear !== null) shiftZ += size.z * (0.5 - pivotFromRear);
  converted.position.set(-center.x, -box.min.y, shiftZ);
  const s = targetLength / Math.max(0.001, size.z);
  outer.scale.setScalar(s);
  outer.updateMatrixWorld(true);

  const out = { group: outer, size: size.multiplyScalar(s), dir, images };
  for (const [name, mesh] of Object.entries(helpers)) {
    // Use the geometry center: TDSLoader mesh.position is not the visual center
    out[name] = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  }
  return out;
}

class TankModel {
  constructor(index, loadout, glowTex, templates = null, worldRef = null) {
    this.worldRef = worldRef;
    this.index = index;
    this.loadout = loadout;
    this.root = new THREE.Group();
    this.root.rotation.order = 'YXZ'; // yaw, then pitch/roll (tipping over edges)
    this.color = TEAM_COLORS[index];
    this.accent = TEAM_ACCENTS[index];
    this.bodyMat = new THREE.MeshStandardMaterial({ color: this.color, roughness: 0.52, metalness: 0.32 });
    this.darkMat = new THREE.MeshStandardMaterial({ color: 0x2b2b26, roughness: 0.75, metalness: 0.35 });
    this.steelMat = new THREE.MeshStandardMaterial({ color: 0x6d6c60, roughness: 0.45, metalness: 0.6 });
    this.accentMat = new THREE.MeshStandardMaterial({ color: this.accent, roughness: 0.5, metalness: 0.2 });
    if (templates) this.buildImported(glowTex, templates);
    else this.build(glowTex);
    this.nameplate = this.makeNameplate();
    this.root.add(this.nameplate);
    this.lastPlate = '';
    this.isOwn = this.index === 0;
  }

  // Archive model: Old Wasp/Hornet M3 hull + Old Railgun M3 turret.
  buildImported(glowTex, templates) {
    const hullTpl = templates.hulls[this.loadout.hull] || templates.hulls.wasp;
    const turretTpl = templates.turret;

    const body = new THREE.Group();
    this.root.add(body);
    this.body = body;

    const hullGroup = hullTpl.group.clone(true);
    hullGroup.traverse(o => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      if (o.name === 'hull') {
        o.material = (Array.isArray(o.material) ? o.material[0] : o.material).clone();
        // Paint over the lightmap base; details overlay keeps PNG colors.
        o.material.map = paintedTankTexture(hullTpl, TEAM_PAINTS[this.index]);
        o.material.color.setHex(0xffffff);
        o.material.needsUpdate = true;
        this.bodyMat = o.material;
      }
    });
    body.add(hullGroup);

    // NOTE: no overlay tread boxes — the archive hull texture already has
    // proper tracks painted on the track line; overlay geometry kept ending
    // up beside the hull / over the fuel drums, so it is gone for good.

    // Turret pivot sits on the hull "mount" marker from the archive model.
    const pivot = new THREE.Group();
    const m = hullTpl.mount || new THREE.Vector3(0, 1.0, 0);
    // Sit the turret on the hull top line: on the Hornet the mount marker is
    // lower than the deck, which used to sink the turret into the hull texture.
    pivot.position.set(m.x, Math.max(m.y * 0.88, hullTpl.size.y - 0.03), m.z);
    body.add(pivot);
    this.turretPivot = pivot;

    const recoil = new THREE.Group();
    pivot.add(recoil);
    this.recoilGroup = recoil;

    const turretGroup = turretTpl.group.clone(true);
    turretGroup.traverse(o => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      if (o.name === 'turret10') {
        o.material = (Array.isArray(o.material) ? o.material[0] : o.material).clone();
        o.material.map = paintedTankTexture(turretTpl, TEAM_PAINTS[this.index]);
        o.material.color.setHex(0xffffff);
        o.material.needsUpdate = true;
        this.turretMat = o.material;
      }
    });
    recoil.add(turretGroup);

    const flashMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xffd27a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    this.flash = new THREE.Sprite(flashMat);
    const mz = turretTpl.muzzle01 || new THREE.Vector3(0, 0.35, 1.9);
    this.flash.position.set(mz.x, mz.y, mz.z + 0.15);
    this.flash.scale.set(1.8, 1.8, 1);
    recoil.add(this.flash);
    this.flashTime = 0;
  }

  addBox(parent, w, h, d, mat, x = 0, y = 0, z = 0) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = true; m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  build(glowTex) {
    const hull = HULLS[this.loadout.hull];
    const s = 0.88 + (hull.radius - 0.98) * 0.62;
    const body = new THREE.Group();
    body.scale.setScalar(s);
    this.root.add(body);
    this.body = body;

    // Tracks
    for (const side of [-1, 1]) {
      const tx = side * 0.69;
      this.addBox(body, 0.32, 0.42, 2.24, this.darkMat, tx, 0.23, 0);
      for (let i = -2; i <= 2; i++) {
        this.addBox(body, 0.35, 0.07, 0.12, this.steelMat, tx, 0.45, i * 0.42);
      }
      for (let i = -1; i <= 1; i++) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.34, 10), this.steelMat);
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(tx, 0.20, i * 0.68);
        wheel.castShadow = true;
        body.add(wheel);
      }
    }
    // Hull
    this.addBox(body, 1.28, 0.44, 2.0, this.bodyMat, 0, 0.54, -0.02);
    const glacis = this.addBox(body, 1.24, 0.26, 0.64, this.bodyMat, 0, 0.66, 0.86);
    glacis.rotation.x = -0.36;
    this.addBox(body, 1.16, 0.08, 1.42, this.steelMat, 0, 0.79, -0.12);
    // Team stripe & rear grille
    this.addBox(body, 1.30, 0.09, 0.22, this.accentMat, 0, 0.55, 0.55);
    this.addBox(body, 0.86, 0.06, 0.34, this.darkMat, 0, 0.84, -0.78);
    // Headlights
    for (const side of [-1, 1]) {
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6),
        new THREE.MeshBasicMaterial({ color: 0xfff0b0 }));
      lamp.position.set(side * 0.46, 0.55, 1.02);
      body.add(lamp);
    }
    // Turret pivot
    const pivot = new THREE.Group();
    pivot.position.set(0, 0.86, -0.1);
    body.add(pivot);
    this.turretPivot = pivot;

    const tType = this.loadout.turret;
    if (tType === 'auto') {
      this.addBox(pivot, 0.92, 0.42, 1.05, this.bodyMat, 0, 0.16, -0.05);
      this.addBox(pivot, 0.96, 0.08, 0.55, this.accentMat, 0, 0.38, -0.1);
    } else if (tType === 'howitzer') {
      const t = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.60, 0.48, 10), this.bodyMat);
      t.position.set(0, 0.2, -0.06); t.castShadow = true; pivot.add(t);
      this.addBox(pivot, 0.7, 0.1, 0.3, this.accentMat, 0, 0.45, -0.1);
    } else {
      const t = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.54, 0.44, 10), this.bodyMat);
      t.position.set(0, 0.19, -0.06); t.castShadow = true; pivot.add(t);
      this.addBox(pivot, 0.46, 0.10, 0.28, this.accentMat, 0, 0.42, -0.1);
    }
    // Hatch & antenna
    const hatch = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.07, 10), this.darkMat);
    hatch.position.set(-0.18, 0.43, -0.26); pivot.add(hatch);
    const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 1.0, 5), this.darkMat);
    ant.position.set(0.32, 0.72, -0.34); pivot.add(ant);

    // Recoil group (barrel)
    const recoil = new THREE.Group();
    pivot.add(recoil);
    this.recoilGroup = recoil;
    const barrelMat = this.steelMat;
    if (tType === 'auto') {
      for (const sx of [-0.15, 0.15]) {
        const b = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.075, 1.45, 8), barrelMat);
        b.rotation.x = Math.PI / 2;
        b.position.set(sx, 0.18, 0.92);
        b.castShadow = true;
        recoil.add(b);
      }
    } else {
      const rad = tType === 'howitzer' ? 0.16 : 0.105;
      const len = tType === 'howitzer' ? 1.28 : 1.58;
      const b = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.9, rad, len, 10), barrelMat);
      b.rotation.x = Math.PI / 2;
      b.position.set(0, 0.20, len / 2 + 0.22);
      b.castShadow = true;
      recoil.add(b);
      const brake = new THREE.Mesh(new THREE.CylinderGeometry(rad * 1.35, rad * 1.35, 0.22, 10), this.darkMat);
      brake.rotation.x = Math.PI / 2;
      brake.position.set(0, 0.20, len + 0.16);
      recoil.add(brake);
    }
    // Muzzle flash sprite
    const flashMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xffd27a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    this.flash = new THREE.Sprite(flashMat);
    this.flash.position.set(0, 0.20, 2.05);
    this.flash.scale.set(1.6, 1.6, 1);
    recoil.add(this.flash);
    this.flashTime = 0;
  }

  makeNameplate() {
    const c = makeCanvas(256, 72), g = c.getContext('2d');
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
    const sp = new THREE.Sprite(mat);
    sp.position.set(0, 2.45, 0);
    sp.scale.set(2.7, 0.76, 1);
    sp.renderOrder = 5;
    this.plateCanvas = c;
    this.plateTex = tex;
    return sp;
  }

  updatePlate(tank) {
    // Own tank: screen-space (camera-attached) HP + charge bars, no
    // nickname — the DOM fills are updated here, position projected in
    // updateScreenPlates(). Enemy: nickname sprite only. Local 2P: both
    // tanks get screen bars.
    this.nameplate.position.set(0, 2.45, 0);
    this.nameplate.scale.set(2.7, 0.76, 1);
    const key = `${tank.name}|${Math.round(tank.hp)}|${Math.round(tank.wp)}|${tank.alive}|${this.isOwn ? 1 : 0}`;
    if (key === this.lastPlate) return;
    this.lastPlate = key;
    const g = this.plateCanvas.getContext('2d');
    g.clearRect(0, 0, 256, 72);
    if (!this.isOwn) {
      g.font = '900 17px "Trebuchet MS", Arial';
      g.textAlign = 'center';
      g.lineWidth = 4;
      g.strokeStyle = 'rgba(8,10,6,0.9)';
      const nm = tank.name.slice(0, 14);
      g.strokeText(nm, 128, 36);
      g.fillStyle = '#ffffff';
      g.fillText(nm, 128, 36);
    } else {
      // Own tank: drive the screen-space DOM bars (positioned per-frame by
      // updateScreenPlates). The nameplate sprite stays hidden for own.
      const hpFrac = clamp(tank.hp / tank.maxHp, 0, 1);
      const bars = this.worldRef && this.worldRef.screenBars[this.index];
      if (bars) {
        bars.hp.style.width = (hpFrac * 100).toFixed(1) + '%';
        bars.hp.style.background = hpFrac < 0.3 ? '#ff5a3c' : '';
        bars.wp.style.width = (clamp(tank.wp / tank.maxWp, 0, 1) * 100).toFixed(1) + '%';
      }
    }
    this.plateTex.needsUpdate = true;
  }

  setTransform(x, z, hullAngle, turretAngle, recoil = 0, hitFlash = 0, alive = true, charge = 0, y = 0, pitch = 0, roll = 0, quat = null) {
    this.root.position.set(x, y, z);
    if (quat && quat.length === 4) {
      // Rigid-body orientation from the physics sim (full quaternion:
      // yaw/pitch/roll incl. flips), normalized defensively.
      const n = Math.hypot(quat[0], quat[1], quat[2], quat[3]) || 1;
      this.root.quaternion.set(quat[0] / n, quat[1] / n, quat[2] / n, quat[3] / n);
    } else {
      this.root.rotation.x = pitch;
      this.root.rotation.z = roll;
      this.root.rotation.y = hullAngle;
    }
    this.turretPivot.rotation.y = wrapAngle(turretAngle - hullAngle);
    this.recoilGroup.position.z = -recoil * 0.7;
    this.bodyMat.emissive.setHex(hitFlash > 0 ? 0x883322 : 0x000000);
    this.bodyMat.emissiveIntensity = hitFlash > 0 ? 0.8 : 0;
    this.body.visible = true;
    this.nameplate.visible = alive && !this.isOwn;
    if (!alive) {
      this.turretPivot.rotation.z = 0.18;
    } else {
      this.turretPivot.rotation.z = 0;
    }
  }

  animateTracks(speed, dt) {
    if (!this.trackTexR || !this.trackTexL || !speed) return;
    const d = speed * dt * 3.4;
    this.trackTexR.offset.x -= d; // +X side tread runs rearward when driving forward
    this.trackTexL.offset.x += d;
  }

  triggerFlash() { this.flashTime = 0.22; }
}

export class World3D {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    // Screen-space HP/charge bars: DOM elements projected from the turret
    // every frame — always upright and fixed-size relative to the CAMERA,
    // not parented to the tank. Rounded bars like classic Tanki HUD.
    this.plateOverlay = document.createElement('div');
    this.plateOverlay.className = 'plate-overlay';
    this.screenBars = [0, 1].map(() => {
      const el = document.createElement('div');
      el.className = 'hpbars';
      el.innerHTML = '<div class="bar"><div class="fill hp"></div></div>'
        + '<div class="bar"><div class="fill wp"></div></div>';
      this.plateOverlay.appendChild(el);
      return { el, hp: el.querySelector('.fill.hp'), wp: el.querySelector('.fill.wp') };
    });
    container.appendChild(this.plateOverlay);
    this._plateV = new THREE.Vector3();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xb9a37e);
    this.scene.fog = new THREE.Fog(0xb9a37e, 48, 105);
    this.camera = new THREE.PerspectiveCamera(55, container.clientWidth / Math.max(1, container.clientHeight), 0.5, 180);
    this.camTarget = new THREE.Vector3(0, 0, 0);
    this.camPos = new THREE.Vector3(0, 28, 24);
    // --- Camera parameters (dolly rig, FOV is CONSTANT — pure dolly, no zoom) ---
    this.camRadiusTarget = 11; // CameraMovementRadius: wheel dolly distance (6..24)
    this.camRadius = 11;       // smoothed current radius
    this.camFollowSpeed = 5;   // CameraMovementSpeed: position follow rate (1/s)
    this.camTargetSpeed = 8;   // look-target follow rate (1/s)
    // Old-railgun charge sprites (terminal-cs/TO-Assets, old/m3):
    // part1 = charging orb, part2 = starburst, part3 = muzzle star flash.
    this.chargeTex = [1, 2, 3].map(i => {
      const t = new THREE.TextureLoader().load(`textures/charge_part${i}.png`);
      t.colorSpace = THREE.SRGBColorSpace;
      return t;
    });
    // The shot beam itself (same TO-Assets old/m3 folder): a vertical
    // 23x500 strip, mapped onto crossed quads along the shot direction.
    this.beamTex = new THREE.TextureLoader().load('textures/railgun.png');
    this.beamTex.colorSpace = THREE.SRGBColorSpace;
    this.shake = 0;
    this.menuCamera = true;
    this.time = 0;

    this.glowTex = glowTexture();
    this.smokeTex = smokeTexture();
    this.concreteTex = concreteTexture(false);
    this.crateTex = concreteTexture(true);
    this.hazardTex = hazardTexture();

    this.setupLights();
    this.buildArena();
    this.tanks = [null, null];
    this.shellMeshes = new Map();
    this.pickupMeshes = new Map();
    this.initPools();
    this.buildReticle();
    this.templates = null;
    this.currentLoadouts = null;
    this.loadModelTemplates();
  }

  async loadModelTemplates() {
    try {
      const [wasp, hornet, railgun] = await Promise.all([
        prepareModelTemplate('wasp', 'hull', ['mount'], 3.15),
        prepareModelTemplate('hornet', 'hull', ['mount'], 3.15),
        prepareModelTemplate('railgun', 'turret10', ['fmnt', 'muzzle01'], 3.55, 0.22),
      ]);
      this.templates = { hulls: { wasp, hornet }, turret: railgun };
      console.info('Old Tanki models loaded: Wasp M3, Hornet M3, Railgun M3');
      if (this.currentLoadouts) this.setLoadouts(this.currentLoadouts);
    } catch (err) {
      console.warn('Archive tank models failed to load, using procedural tanks:', err);
    }
  }

  setupLights() {
    this.scene.add(new THREE.HemisphereLight(0xfff0d0, 0x6e5f47, 0.85));
    const sun = new THREE.DirectionalLight(0xffeed0, 1.5);
    sun.position.set(20, 38, 16);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const d = 32;
    sun.shadow.camera.left = -d; sun.shadow.camera.right = d;
    sun.shadow.camera.top = d; sun.shadow.camera.bottom = -d;
    sun.shadow.camera.near = 5; sun.shadow.camera.far = 90;
    sun.shadow.bias = -0.0006;
    this.scene.add(sun);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.12));
  }

  buildArena() {
    const W = ARENA.halfW * 2 + 10, D = ARENA.halfD * 2 + 10;
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(W, D),
      new THREE.MeshStandardMaterial({ map: groundTexture(), roughness: 0.95 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    const wallMat = new THREE.MeshStandardMaterial({ map: this.concreteTex, roughness: 0.85 });
    const stripeMat = new THREE.MeshStandardMaterial({ map: this.hazardTex, roughness: 0.7 });
    const hw = ARENA.halfW, hd = ARENA.halfD;
    const wallDefs = [
      { x: 0, z: -hd - 0.55, w: hw * 2 + 2.4, d: 1.1 },
      { x: 0, z: hd + 0.55, w: hw * 2 + 2.4, d: 1.1 },
      { x: -hw - 0.55, z: 0, w: 1.1, d: hd * 2 + 0.2 },
      { x: hw + 0.55, z: 0, w: 1.1, d: hd * 2 + 0.2 },
    ];
    for (const w of wallDefs) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w.w, ARENA.wallHeight, w.d), wallMat);
      b.position.set(w.x, ARENA.wallHeight / 2, w.z);
      b.castShadow = true; b.receiveShadow = true;
      this.scene.add(b);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(w.w, 0.14, w.d + 0.04), stripeMat);
      cap.position.set(w.x, ARENA.wallHeight + 0.02, w.z);
      cap.castShadow = true;
      this.scene.add(cap);
    }
    // Corner towers
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.15, 3.6, 8), wallMat);
      tower.position.set(sx * (hw + 0.6), 1.8, sz * (hd + 0.6));
      tower.castShadow = true; tower.receiveShadow = true;
      this.scene.add(tower);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 0.2, 8), stripeMat);
      cap.position.set(sx * (hw + 0.6), 3.65, sz * (hd + 0.6));
      this.scene.add(cap);
    }

    // Interior obstacles
    for (const ob of ARENA.obstacles) {
      const isCrate = ob.kind === 'crate';
      const mat = new THREE.MeshStandardMaterial({ map: isCrate ? this.crateTex : this.concreteTex, roughness: 0.85 });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(ob.w, ob.h, ob.d), mat);
      mesh.position.set(ob.x, ob.h / 2, ob.z);
      mesh.castShadow = true; mesh.receiveShadow = true;
      this.scene.add(mesh);
      const top = new THREE.Mesh(new THREE.BoxGeometry(ob.w + 0.12, 0.12, ob.d + 0.12),
        new THREE.MeshStandardMaterial({ color: isCrate ? 0x6d5636 : 0x7b7868, roughness: 0.8 }));
      top.position.set(ob.x, ob.h + 0.04, ob.z);
      top.castShadow = true;
      this.scene.add(top);
    }

    // Outside desert dunes & barrels for atmosphere
    const duneMat = new THREE.MeshStandardMaterial({ color: 0xbda176, roughness: 1 });
    for (let i = 0; i < 22; i++) {
      const a = (i / 22) * Math.PI * 2 + 0.3;
      const r = 27 + Math.random() * 12;
      const dune = new THREE.Mesh(new THREE.SphereGeometry(2 + Math.random() * 3, 8, 6), duneMat);
      dune.scale.set(1.6, 0.22 + Math.random() * 0.15, 1.2);
      dune.position.set(Math.cos(a) * r, 0.1, Math.sin(a) * r * 0.78);
      dune.receiveShadow = true;
      this.scene.add(dune);
    }
    const barrelMat = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.7 });
    for (const [x, z] of [[-24, -12], [-24, -10.5], [24, 12], [24, 10.5], [0, -20], [0, 20]]) {
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.1, 10), barrelMat);
      bar.position.set(x, 0.55, z);
      bar.castShadow = true;
      this.scene.add(bar);
    }
  }

  initPools() {
    this.particles = [];
    this.particleGeo = new THREE.SphereGeometry(1, 6, 5);
    for (let i = 0; i < 280; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1 });
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.particles.push({ mesh, life: 0, maxLife: 1, vx: 0, vy: 0, vz: 0, scale: 0.2, gravity: 0 });
    }
    this.pIndex = 0;
    this.dustPuffs = [];
    for (let i = 0; i < 48; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.smokeTex, color: 0xbfae8e, transparent: true, opacity: 0, depthWrite: false,
      });
      const mesh = new THREE.Sprite(mat);
      mesh.visible = false;
      mesh.renderOrder = 2;
      this.scene.add(mesh);
      this.dustPuffs.push({ mesh, mat, life: 0, maxLife: 1, vx: 0, vy: 0, vz: 0, scale: 0.5, spin: 0 });
    }
    this.dustIndex = 0;
    this.rings = [];
    for (let i = 0; i < 14; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xffc46b, transparent: true, opacity: 0.7, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
      const mesh = new THREE.Mesh(new THREE.RingGeometry(0.72, 1, 28), mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.visible = false;
      this.scene.add(mesh);
      this.rings.push({ mesh, life: 0, maxLife: 0.5, scale: 1 });
    }
    this.rIndex = 0;
    this.beams = [];
    // Unit quads with the beam strip mapped lengthwise (swap U/V: the strip
    // runs along image V, the quad length runs along U). Origin at the left
    // edge so scaling X grows the beam out of the muzzle.
    const mkBeamGeo = (horizontal) => {
      const g = new THREE.PlaneGeometry(1, 1);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) {
        const u = uv.getX(i), v = uv.getY(i);
        uv.setXY(i, v, u);
      }
      g.translate(0.5, 0, 0);
      if (horizontal) g.rotateX(-Math.PI / 2);
      return g;
    };
    const beamGeoV = mkBeamGeo(false); // vertical quad (seen from the side)
    const beamGeoH = mkBeamGeo(true);  // horizontal quad (seen from above/behind)
    for (let i = 0; i < 10; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: this.beamTex, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      });
      mat.color.setRGB(1.9, 1.9, 1.9); // sprite is dim/feathered: boost additively
      const mesh = new THREE.Group();
      mesh.add(new THREE.Mesh(beamGeoV, mat));
      mesh.add(new THREE.Mesh(beamGeoH, mat));
      mesh.visible = false;
      this.scene.add(mesh);
      this.beams.push({ mesh, mats: [mat], life: 0, maxLife: 0.22, len: 1 });
    }
    this.bIndex = 0;
  }

  spawnBeam(x, z, angle, len, power) {
    const b = this.beams[this.bIndex];
    this.bIndex = (this.bIndex + 1) % this.beams.length;
    b.mesh.visible = true;
    b.mesh.position.set(x, 1.02, z);
    // Group +X must point along the shot dir (sin a, 0, cos a).
    b.mesh.rotation.set(0, angle - Math.PI / 2, 0);
    const thick = power ? 0.62 : 0.46;
    b.mesh.scale.set(0.01, thick, thick);
    b.len = Math.max(0.01, len);
    for (const m of b.mats) m.opacity = 0.95;
    b.life = b.maxLife = 0.22;
  }

  buildReticle() {
    this.reticle = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: 0xffc85c, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.40, 0.48, 24), mat);
    ring.rotation.x = -Math.PI / 2;
    this.reticle.add(ring);
    const dot = new THREE.Mesh(new THREE.CircleGeometry(0.08, 12), mat);
    dot.rotation.x = -Math.PI / 2;
    this.reticle.add(dot);
    for (let i = 0; i < 4; i++) {
      const tick = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.06), mat);
      tick.rotation.x = -Math.PI / 2;
      tick.rotation.z = i * Math.PI / 2;
      tick.position.set(Math.sin(i * Math.PI / 2) * 0.68, 0, Math.cos(i * Math.PI / 2) * 0.68);
      this.reticle.add(tick);
    }
    this.reticleMat = mat;
    this.reticle.position.y = 0.06;
    this.scene.add(this.reticle);

    const guideGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    this.guideMat = new THREE.LineDashedMaterial({ color: 0xffd27a, dashSize: 0.42, gapSize: 0.28, transparent: true, opacity: 0.45 });
    this.guide = new THREE.Line(guideGeo, this.guideMat);
    this.scene.add(this.guide);
    this.reticle.visible = false;
    this.guide.visible = false;
  }

  setLoadouts(loadouts) {
    this.currentLoadouts = loadouts.map(l => ({ hull: l?.hull, turret: l?.turret }));
    for (let i = 0; i < 2; i++) {
      if (this.tanks[i]) this.scene.remove(this.tanks[i].root);
      this.tanks[i] = new TankModel(i, loadouts[i], this.glowTex, this.templates, this);
      this.scene.add(this.tanks[i].root);
    }
    if (this.lastTanks) this.syncTanks(this.lastTanks, 0);
  }

  spawnParticle(x, y, z, vx, vy, vz, color, scale, life, gravity = -8) {
    const p = this.particles[this.pIndex];
    this.pIndex = (this.pIndex + 1) % this.particles.length;
    p.mesh.visible = true;
    p.mesh.position.set(x, y, z);
    p.mesh.material.color.setHex(color);
    p.mesh.material.opacity = 1;
    p.mesh.scale.setScalar(scale);
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.scale = scale; p.life = life; p.maxLife = life; p.gravity = gravity;
  }

  spawnDust(x, y, z, vx, vy, vz, scale, life) {
    const p = this.dustPuffs[this.dustIndex];
    this.dustIndex = (this.dustIndex + 1) % this.dustPuffs.length;
    p.mesh.visible = true;
    p.mesh.position.set(x, y, z);
    p.mesh.scale.set(scale, scale, 1);
    p.mat.rotation = Math.random() * Math.PI * 2;
    p.mat.opacity = 0;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.scale = scale; p.life = life; p.maxLife = life;
    p.spin = (Math.random() - 0.5) * 1.4;
  }

  spawnRing(x, z, color, maxScale, life = 0.45) {
    const r = this.rings[this.rIndex];
    this.rIndex = (this.rIndex + 1) % this.rings.length;
    r.mesh.visible = true;
    r.mesh.position.set(x, 0.09, z);
    r.mesh.material.color.setHex(color);
    r.mesh.material.opacity = 0.75;
    r.mesh.scale.setScalar(0.25);
    r.life = life; r.maxLife = life; r.scale = maxScale;
  }

  burst(x, z, count, colors, speed = 5, size = 0.16, life = 0.45, y = 0.6) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = speed * (0.4 + Math.random() * 0.8);
      this.spawnParticle(
        x, y, z,
        Math.cos(a) * sp, 1.5 + Math.random() * speed * 0.7, Math.sin(a) * sp,
        colors[i % colors.length], size * (0.6 + Math.random() * 0.8), life * (0.7 + Math.random() * 0.6)
      );
    }
  }

  handleEvents(events, ownIndex = -1) {
    for (const ev of events) {
      switch (ev.type) {
        case 'fire': {
          const d = dirFromAngle(ev.dir);
          const mx = ev.x + d.x * 0.3, mz = ev.z + d.z * 0.3;
          const model = this.tanks[ev.tank];
          if (model) model.triggerFlash();
          this.burst(mx, mz, ev.power ? 16 : 9, ev.power ? [0xffd166, 0xff8c2b, 0x55504a] : [0xffdf94, 0xd8c39c, 0x55504a],
            ev.power ? 4.5 : 3, ev.power ? 0.22 : 0.15, 0.4, 0.85);
          if (ev.tank === ownIndex) this.shake = Math.max(this.shake, ev.power ? 0.32 : 0.16);
          break;
        }
        case 'railgun': {
          // Charge-sheet muzzle sprites (triggerFlash) + the railgun.png beam
          // quad growing out of the muzzle. No impact ring/bursts (removed).
          const model = this.tanks[ev.tank];
          if (model) model.triggerFlash();
          this.spawnBeam(ev.x, ev.z, ev.dir, ev.len, ev.power);
          if (ev.tank === ownIndex) this.shake = Math.max(this.shake, ev.power ? 0.5 : 0.32);
          break;
        }
        case 'land': {
          for (let i = 0; i < 10; i++) {
            const a = Math.random() * Math.PI * 2, rr = 0.7 + Math.random() * 0.8;
            this.spawnDust(ev.x + Math.cos(a) * rr, 0.16, ev.z + Math.sin(a) * rr,
              Math.cos(a) * 1.4, 0.5 + Math.random() * 0.5, Math.sin(a) * 1.4,
              0.4 + Math.random() * 0.3, 0.7 + Math.random() * 0.5);
          }
          break;
        }
        case 'bounce':
          this.burst(ev.x, ev.z, 7, [0xffe398, 0xffffff, 0xd9902b], 4.5, 0.09, 0.25, 0.6);
          break;
        case 'hit':
          this.burst(ev.x, ev.z, 9, [0xffb347, 0xff6b35, 0x4d4a42], 5, 0.13, 0.35, 0.8);
          if (ev.tank === ownIndex) this.shake = Math.max(this.shake, 0.4);
          break;
        case 'explosion': {
          const big = ev.power || ev.direct >= 0;
          const n = big ? 26 : 14;
          this.burst(ev.x, ev.z, n, [0xffd86b, 0xff8a2b, 0xd9431f, 0x3e3b36],
            big ? 7 : 5, big ? 0.30 : 0.20, big ? 0.7 : 0.5, 0.7);
          this.spawnRing(ev.x, ev.z, big ? 0xffa43b : 0xffd27a, big ? 3.6 : 2.1, big ? 0.5 : 0.38);
          const dist = ownIndex >= 0 ? Math.hypot(this.camTarget.x - ev.x, this.camTarget.z - ev.z) : 10;
          if (dist < 18) this.shake = Math.max(this.shake, big ? 0.65 : 0.32);
          break;
        }
        case 'tankDestroyed':
          this.burst(ev.x, ev.z, 44, [0xffd86b, 0xff7a1f, 0xc93018, 0x2b2824, 0x55504a],
            10, 0.36, 1.1, 0.9);
          this.spawnRing(ev.x, ev.z, 0xff7a2b, 5.2, 0.65);
          this.shake = Math.max(this.shake, 0.95);
          break;
        case 'pickup':
          this.spawnRing(ev.x, ev.z, ev.kind === 'repair' ? 0x78c850 : ev.kind === 'energy' ? 0x46c6e8 : 0xffd15c, 2.0, 0.45);
          this.burst(ev.x, ev.z, 12, ev.kind === 'repair' ? [0x9be267, 0xffffff] : ev.kind === 'energy' ? [0x7ce6ff, 0xffffff] : [0xffd15c, 0xffffff], 4, 0.14, 0.45, 0.9);
          break;
        case 'pickupSpawn':
          this.spawnRing(ev.x, ev.z, 0xf0c96a, 1.6, 0.5);
          break;
      }
    }
  }

  makeShellMesh(power) {
    const g = new THREE.Group();
    const core = new THREE.Mesh(new THREE.SphereGeometry(power ? 0.24 : 0.16, 8, 6),
      new THREE.MeshBasicMaterial({ color: power ? 0xffe08a : 0xfff2c4 }));
    g.add(core);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.glowTex, color: power ? 0xff8c2b : 0xffd27a,
      transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    glow.scale.setScalar(power ? 1.7 : 1.05);
    g.add(glow);
    this.scene.add(g);
    return g;
  }

  makePickupMesh(kind) {
    const g = new THREE.Group();
    const col = kind === 'repair' ? 0x78c850 : kind === 'energy' ? 0x46c6e8 : 0xffd15c;
    const base = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.62, 20),
      new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.65, side: THREE.DoubleSide }));
    base.rotation.x = -Math.PI / 2;
    base.position.y = 0.06;
    g.add(base);
    const icon = new THREE.Group();
    icon.position.y = 0.85;
    const mat = new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.35, roughness: 0.35, metalness: 0.25 });
    if (kind === 'repair') {
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.62, 0.62), mat);
      icon.add(box);
      const w = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.66), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      const h = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.42, 0.66), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      icon.add(w, h);
    } else if (kind === 'energy') {
      icon.add(new THREE.Mesh(new THREE.OctahedronGeometry(0.46), mat));
    } else {
      icon.add(new THREE.Mesh(new THREE.DodecahedronGeometry(0.45), mat));
    }
    icon.traverse(o => { if (o.isMesh) o.castShadow = true; });
    g.add(icon);
    g.userData.icon = icon;
    g.userData.base = base;
    this.scene.add(g);
    return g;
  }

  syncEntities(shells, pickups, dt) {
    const activeShells = new Set();
    for (const s of shells) {
      activeShells.add(s.id);
      let mesh = this.shellMeshes.get(s.id);
      if (!mesh) {
        mesh = this.makeShellMesh(s.power);
        this.shellMeshes.set(s.id, mesh);
      }
      mesh.position.set(s.x, 0.72, s.z);
      if (Math.random() < 0.65) {
        this.spawnParticle(s.x, 0.72, s.z, (Math.random() - 0.5) * 0.4, 0.3, (Math.random() - 0.5) * 0.4,
          s.power ? 0xff9b3d : 0xffd27a, s.power ? 0.10 : 0.07, 0.22, 0);
      }
    }
    for (const [id, mesh] of this.shellMeshes) {
      if (!activeShells.has(id)) {
        this.scene.remove(mesh);
        this.shellMeshes.delete(id);
      }
    }

    const activePickups = new Set();
    for (const p of pickups) {
      activePickups.add(p.id);
      let mesh = this.pickupMeshes.get(p.id);
      if (!mesh) {
        mesh = this.makePickupMesh(p.kind);
        this.pickupMeshes.set(p.id, mesh);
      }
      mesh.position.set(p.x, 0, p.z);
      mesh.userData.icon.rotation.y += dt * 1.8;
      mesh.userData.icon.position.y = 0.85 + Math.sin(this.time * 3 + p.id) * 0.13;
      mesh.userData.base.rotation.z += dt * 0.9;
    }
    for (const [id, mesh] of this.pickupMeshes) {
      if (!activePickups.has(id)) {
        this.scene.remove(mesh);
        this.pickupMeshes.delete(id);
      }
    }
  }

  syncTanks(tanks, dt, ownIndex = 0, bothBars = false) {
    this.lastTanks = tanks;
    for (let i = 0; i < 2; i++) {
      const t = tanks[i], m = this.tanks[i];
      if (!t || !m) continue;
      m.isOwn = bothBars || i === ownIndex;
      m.setTransform(t.x, t.z, t.hullAngle, t.turretAngle, t.recoil || 0, t.hitFlash || 0, t.alive, t.charge || 0, t.y || 0, t.pitch || 0, t.roll || 0, t.q || null);
      m.updatePlate(t);
      m.flashTime = Math.max(0, m.flashTime - dt);
      // Warmup flash at the barrel tip: grows and flickers while the railgun
      // charges up — this demasks the shooter, exactly like classic Tanki.
      const warming = t.gunState === 'warmup';
      const w01 = warming ? clamp(t.warmup01 || 0, 0, 1) : 0;
      const demask = warming ? clamp(0.2 + 0.7 * w01 + Math.sin(this.time * 42) * 0.18 * w01, 0, 0.95) : 0;
      const shotP = m.flashTime > 0 ? m.flashTime / 0.22 : 0;
      m.flash.material.opacity = Math.max(shotP, demask);
      const sheet = this.chargeTex;
      if (sheet && sheet[0].image) {
        // Charging: orb grows at the muzzle; pre-shot flare at the end.
        // Shot: starburst frame, then the star flash frame.
        const want = warming ? (w01 > 0.85 ? sheet[1] : sheet[0]) : (shotP > 0.5 ? sheet[1] : sheet[2]);
        if (m.flash.material.map !== want) {
          m.flash.material.map = want;
          m.flash.material.color.setHex(0xffffff);
          m.flash.material.needsUpdate = true;
        }
        const fs = warming ? 1.0 + w01 * 1.8 : (shotP > 0 ? 2.6 - shotP * 0.6 : 1.8);
        m.flash.scale.set(fs, fs, 1);
      } else {
        const flashScale = warming ? 1.1 + w01 * 1.7 : 1.8;
        m.flash.scale.set(flashScale, flashScale, 1);
      }
      // Animated treads + dust kicked up under each track
      const groundSpeed = t.speedCur || 0;
      m.animateTracks(t.alive ? groundSpeed : 0, dt);
      if (t.alive && !(t.y > 0.05) && Math.abs(groundSpeed) > 1.2
          && Math.random() < dt * 30 * Math.min(1, Math.abs(groundSpeed) / 9)) {
        const d = dirFromAngle(t.hullAngle);
        const perp = { x: d.z, z: -d.x };
        const trackOff = (t.radius || 1.1) * 0.78;
        const side = Math.random() < 0.5 ? -1 : 1;
        const bx = t.x - d.x * 1.35 + perp.x * trackOff * side;
        const bz = t.z - d.z * 1.35 + perp.z * trackOff * side;
        const back = -Math.sign(groundSpeed) * Math.abs(groundSpeed) * 0.16;
        this.spawnDust(bx, 0.18, bz,
          d.x * back + perp.x * side * 0.25 + (Math.random() - 0.5) * 0.5,
          0.45 + Math.random() * 0.5,
          d.z * back + perp.z * side * 0.25 + (Math.random() - 0.5) * 0.5,
          0.45 + Math.random() * 0.35, 0.9 + Math.random() * 0.7);
      }
    }
  }

  updateAim() {
    // Reticle removed by request: never shown.
    if (this.reticle) this.reticle.visible = false;
    if (this.guide) this.guide.visible = false;
  }

  dollyBy(amount) {
    this.camRadiusTarget = clamp((this.camRadiusTarget || 11) + amount, 6, 24);
  }

  addZoom(deltaY) {
    const step = Math.sign(deltaY) * (Math.abs(deltaY) > 40 ? 1.3 : 0.5);
    this.dollyBy(step);
  }

  updateCamera(tanks, dt, local2p, ownIndex) {
    this.time += dt;
    const a = tanks[0], b = tanks[1];
    let desiredPos, desiredTarget;
    if (this.menuCamera) {
      const tx = Math.sin(this.time * 0.13) * 4;
      const tz = Math.cos(this.time * 0.11) * 3;
      desiredPos = new THREE.Vector3(tx, 30, tz + 23);
      desiredTarget = new THREE.Vector3(tx, 0, tz - 1.2);
    } else if (local2p && a && b) {
      // Two players share one screen: keep the overview framing both tanks.
      const tx = (a.x + b.x) * 0.5;
      const tz = (a.z + b.z) * 0.5;
      const sep = Math.hypot(a.x - b.x, a.z - b.z);
      const height = clamp((23 + sep * 0.62) * ((this.camRadiusTarget || 11) / 11), 14, 55);
      desiredPos = new THREE.Vector3(tx, height, tz + height * 0.72);
      desiredTarget = new THREE.Vector3(tx, 0, tz - 1.2);
    } else if (a || b) {
      const own = (ownIndex === 1 ? b : a) || a || b;
      if (own && !own.alive) {
        // Trigger DEATH: the camera loses player control — wide two-tank shot
        // with a slow drift (cutscene framing), until respawn.
        const tx = (a.x + b.x) * 0.5;
        const tz = (a.z + b.z) * 0.5;
        desiredPos = new THREE.Vector3(tx + Math.sin(this.time * 0.15) * 5, 27, tz + 21);
        desiredTarget = new THREE.Vector3(tx, 0, tz - 1);
      } else {
        // Third-person dolly rig behind the player's own tank, along the gun.
        const d = dirFromAngle(own.turretAngle);
        // Smooth the radius so wheel steps become a physical dolly glide.
        this.camRadius += ((this.camRadiusTarget || 11) - (this.camRadius || 11)) * (1 - Math.exp(-dt * 6));
        // NOTE: no aim/warmup trigger on the rig — the radius is purely
        // player-controlled (wheel/Q/E), so the height never bobs on a shot.
        const r = this.camRadius || 11;
        // Tilt: the farther the dolly, the higher the angle (plan view);
        // close in = low angle, more presence.
        const tNorm = clamp((r - 6) / 18, 0, 1);
        const tilt = (24 + tNorm * 18) * Math.PI / 180;
        const back = r * Math.cos(tilt);
        const up = 1.1 + r * Math.sin(tilt);
        desiredPos = new THREE.Vector3(
          clamp(own.x - d.x * back, -38, 38),
          up,
          clamp(own.z - d.z * back, -32, 32),
        );
        const aimOff = 5; // CameraAimPosition: constant point ahead of the barrel
        desiredTarget = new THREE.Vector3(own.x + d.x * aimOff, 0.9, own.z + d.z * aimOff);
      }
    } else {
      desiredPos = new THREE.Vector3(0, 25, 18);
      desiredTarget = new THREE.Vector3(0, 0, -1.2);
    }
    const k = 1 - Math.exp(-dt * (this.camFollowSpeed || 5));
    const kT = 1 - Math.exp(-dt * (this.camTargetSpeed || 8));
    this.camPos.lerp(desiredPos, k);
    this.camTarget.lerp(desiredTarget, kT);
    this.shake = Math.max(0, this.shake - dt * 2.2);
    const sx = (Math.random() - 0.5) * this.shake;
    const sy = (Math.random() - 0.5) * this.shake;
    this.camera.position.set(this.camPos.x + sx, this.camPos.y + sy, this.camPos.z);
    this.camera.lookAt(this.camTarget);
  }

  updateParticles(dt) {
    for (const p of this.dustPuffs) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) { p.mesh.visible = false; p.mat.opacity = 0; continue; }
      const f = 1 - p.life / p.maxLife; // age 0 -> 1
      const drag = Math.exp(-1.6 * dt);
      p.vx *= drag; p.vz *= drag;
      p.vy += (0.22 - p.vy) * Math.min(1, dt * 2); // settles into a slow rise
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      if (p.mesh.position.y < 0.16) p.mesh.position.y = 0.16;
      const sc = p.scale * (0.55 + f * 2.3); // expands as it dissipates
      p.mesh.scale.set(sc, sc, 1);
      p.mat.rotation += p.spin * dt;
      p.mat.opacity = 0.32 * Math.sin(Math.PI * Math.min(1, f * 1.08));
    }
    for (const p of this.particles) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) { p.mesh.visible = false; continue; }
      p.vy += p.gravity * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      if (p.mesh.position.y < 0.08) { p.mesh.position.y = 0.08; p.vy *= -0.35; p.vx *= 0.7; p.vz *= 0.7; }
      const f = p.life / p.maxLife;
      p.mesh.material.opacity = clamp(f * 1.4, 0, 1);
      p.mesh.scale.setScalar(p.scale * (0.45 + f * 0.75));
    }
    for (const r of this.rings) {
      if (r.life <= 0) continue;
      r.life -= dt;
      if (r.life <= 0) { r.mesh.visible = false; continue; }
      const f = 1 - r.life / r.maxLife;
      r.mesh.scale.setScalar(0.25 + r.scale * f);
      r.mesh.material.opacity = 0.75 * (1 - f);
    }
    for (const b of this.beams) {
      if (b.life <= 0) continue;
      b.life -= dt;
      if (b.life <= 0) { b.mesh.visible = false; continue; }
      const f = b.life / b.maxLife;
      const grow = Math.min(1, (1 - f) * 4); // full length in the first 25%
      b.mesh.scale.x = Math.max(0.01, b.len * grow);
      for (const m of b.mats) m.opacity = 0.95 * f;
    }
  }

  resize() {
    const w = this.container.clientWidth, h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  updateScreenPlates() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    for (let i = 0; i < 2; i++) {
      const bars = this.screenBars[i];
      const m = this.tanks[i];
      const t = this.lastTanks && this.lastTanks[i];
      const show = !!(m && t && t.alive && m.isOwn && m.turretPivot);
      if (!show) { bars.el.style.display = 'none'; continue; }
      // Project a point just above the turret roof onto the screen; the DOM
      // bars stay upright at a fixed pixel size (attached to the camera).
      m.turretPivot.getWorldPosition(this._plateV);
      this._plateV.y += 0.95;
      this._plateV.project(this.camera);
      if (this._plateV.z > 1 || this._plateV.z < -1) { bars.el.style.display = 'none'; continue; }
      const x = (this._plateV.x * 0.5 + 0.5) * w;
      const y = (-this._plateV.y * 0.5 + 0.5) * h;
      bars.el.style.display = 'flex';
      bars.el.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) translate(-50%,-50%)';
    }
  }

  render() {
    this.scene.updateMatrixWorld();
    this.updateScreenPlates();
    this.renderer.render(this.scene, this.camera);
  }
}
