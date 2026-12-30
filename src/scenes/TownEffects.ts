import Phaser from 'phaser';
import { FACILITIES, ROADS, TOWN_GRID_SIZE } from '../data/townData';
import type { FacilityId, RoadId, WeatherState } from '../types';

export interface IsoPoint {
  x: number;
  y: number;
}

export type GridToIsoFn = (gx: number, gy: number) => IsoPoint;

export interface GridCoord {
  gx: number;
  gy: number;
}

export type VehicleKind =
  | 'fire_truck'
  | 'ambulance'
  | 'patrol_van'
  | 'car_mint'
  | 'car_amber'
  | 'mini_bus';

export interface TownVehicle {
  id: number;
  kind: VehicleKind;
  isEmergency: boolean;
  waypoints: GridCoord[];
  segIndex: number;
  segT: number;
  speed: number; // grid units per second
  holdTimer: number;
  returning: boolean;
  waterSpray: boolean;
  gx: number;
  gy: number;
  dirX: number;
  dirY: number;
  done: boolean;
}

export interface AmbientWalker {
  waypoints: GridCoord[];
  segIndex: number;
  segT: number;
  speed: number;
  shirtColor: number;
  hairColor: number;
  laneOffset: number;
  phase: number;
  gx: number;
  gy: number;
  facingRight: boolean;
}

export type ParticleKind =
  | 'sparkle'
  | 'dust'
  | 'smoke'
  | 'flame'
  | 'splash'
  | 'leaf'
  | 'spark'
  | 'pebble'
  | 'water_jet';

export interface WorldParticle {
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: number;
  rotation: number;
  vRot: number;
}

// Road network tiles matching TownScene terrain
const ROAD_SET = new Set<string>();
const ROAD_LIST: GridCoord[] = [];

function initRoadGraph(): void {
  if (ROAD_SET.size > 0) return;
  const add = (gx: number, gy: number) => {
    if (gx < 0 || gy < 0 || gx >= TOWN_GRID_SIZE || gy >= TOWN_GRID_SIZE) return;
    const k = `${gx},${gy}`;
    if (!ROAD_SET.has(k)) {
      ROAD_SET.add(k);
      ROAD_LIST.push({ gx, gy });
    }
  };
  for (let gy = 0; gy < TOWN_GRID_SIZE; gy++) add(3, gy);
  for (let gx = 0; gx < TOWN_GRID_SIZE; gx++) add(gx, 3);
  add(2, 1);
  add(3, 1);
  add(4, 1);
  add(5, 1);
  add(5, 2);
}

initRoadGraph();

const FACILITY_ROAD_ACCESS: Record<FacilityId, GridCoord> = {
  hill: { gx: 2, gy: 1 },
  elementary_school: { gx: 4, gy: 1 },
  shelter: { gx: 5, gy: 1 },
  residential_north: { gx: 1, gy: 3 },
  command_center: { gx: 4, gy: 3 },
  warehouse: { gx: 6, gy: 3 },
  park: { gx: 0, gy: 3 },
  shopping_street: { gx: 2, gy: 3 },
  fire_station: { gx: 4, gy: 3 },
  hospital: { gx: 6, gy: 3 },
  river: { gx: 3, gy: 5 },
  residential_river: { gx: 3, gy: 6 },
  station: { gx: 3, gy: 6 },
  junior_high: { gx: 3, gy: 6 },
};

export function getFacilityRoadAccess(id: FacilityId): GridCoord {
  return FACILITY_ROAD_ACCESS[id] ?? { gx: 3, gy: 3 };
}

export function getRoadCoord(id: RoadId): GridCoord {
  const r = ROADS.find((item) => item.id === id);
  return r ? { gx: r.gx, gy: r.gy } : { gx: 3, gy: 3 };
}

export function getFacilityCoord(id: FacilityId): GridCoord {
  const f = FACILITIES.find((item) => item.id === id);
  return f ? { gx: f.gx, gy: f.gy } : { gx: 3, gy: 3 };
}

/** BFS shortest path along the town road network */
export function findRoadPath(start: GridCoord, end: GridCoord): GridCoord[] {
  const startKey = `${start.gx},${start.gy}`;
  const endKey = `${end.gx},${end.gy}`;
  if (startKey === endKey) return [start];

  const queue: GridCoord[] = [start];
  const parent = new Map<string, GridCoord | null>();
  parent.set(startKey, null);

  const dirs: [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const ck = `${cur.gx},${cur.gy}`;
    if (ck === endKey) break;

    for (const [dx, dy] of dirs) {
      const nx = cur.gx + dx;
      const ny = cur.gy + dy;
      const nk = `${nx},${ny}`;
      if (!ROAD_SET.has(nk) || parent.has(nk)) continue;
      parent.set(nk, cur);
      queue.push({ gx: nx, gy: ny });
    }
  }

  if (!parent.has(endKey)) {
    return [start, end];
  }

  const path: GridCoord[] = [];
  let cur: GridCoord | null = end;
  while (cur) {
    path.push(cur);
    cur = parent.get(`${cur.gx},${cur.gy}`) ?? null;
  }
  path.reverse();
  return path;
}

/** Build a smooth path from one facility to another via the road network */
export function buildFacilityPath(fromId: FacilityId, toId: FacilityId): GridCoord[] {
  const fromPos = getFacilityCoord(fromId);
  const toPos = getFacilityCoord(toId);
  const roadStart = getFacilityRoadAccess(fromId);
  const roadEnd = getFacilityRoadAccess(toId);
  const roadPath = findRoadPath(roadStart, roadEnd);
  const full: GridCoord[] = [fromPos, ...roadPath, toPos];
  // Deduplicate adjacent identical coordinates
  return full.filter(
    (pt, i) => i === 0 || pt.gx !== full[i - 1].gx || pt.gy !== full[i - 1].gy,
  );
}

/** Sample a point along a polyline of GridCoords at normalized t in [0, 1] */
export function samplePath(
  path: GridCoord[],
  t: number,
): { gx: number; gy: number; dirX: number; dirY: number } {
  if (path.length === 0) return { gx: 3, gy: 3, dirX: 1, dirY: 0 };
  if (path.length === 1) return { gx: path[0].gx, gy: path[0].gy, dirX: 1, dirY: 0 };

  const clamped = Phaser.Math.Clamp(t, 0, 1);
  const totalSegs = path.length - 1;
  const scaled = clamped * totalSegs;
  const idx = Math.min(Math.floor(scaled), totalSegs - 1);
  const localT = scaled - idx;
  const a = path[idx];
  const b = path[idx + 1];
  return {
    gx: Phaser.Math.Linear(a.gx, b.gx, localT),
    gy: Phaser.Math.Linear(a.gy, b.gy, localT),
    dirX: b.gx - a.gx,
    dirY: b.gy - a.gy,
  };
}

const WALKER_ROUTES: GridCoord[][] = [
  [
    { gx: 0, gy: 3 },
    { gx: 3, gy: 3 },
    { gx: 6, gy: 3 },
    { gx: 3, gy: 3 },
  ],
  [
    { gx: 3, gy: 1 },
    { gx: 3, gy: 3 },
    { gx: 3, gy: 6 },
    { gx: 3, gy: 3 },
  ],
  [
    { gx: 2, gy: 1 },
    { gx: 5, gy: 1 },
    { gx: 5, gy: 3 },
    { gx: 3, gy: 3 },
    { gx: 3, gy: 1 },
  ],
  [
    { gx: 1, gy: 3 },
    { gx: 3, gy: 3 },
    { gx: 3, gy: 5 },
    { gx: 3, gy: 3 },
  ],
];

const SHIRT_PALETTE = [0xef4444, 0x3b82f6, 0x10b981, 0xf59e0b, 0xec4899, 0x8b5cf6, 0x06b6d4];
const HAIR_PALETTE = [0x1e293b, 0x451a03, 0x713f12, 0x334155];

export class TownAnimator {
  vehicles: TownVehicle[] = [];
  walkers: AmbientWalker[] = [];
  particles: WorldParticle[] = [];

  private nextVehicleId = 1;
  private ambientCarTimer = 0;

  constructor() {
    this.initAmbientWalkers();
    this.initAmbientVehicles();
  }

  reset(): void {
    this.vehicles = [];
    this.particles = [];
    this.ambientCarTimer = 0;
    this.initAmbientWalkers();
    this.initAmbientVehicles();
  }

  private initAmbientWalkers(): void {
    this.walkers = [];
    for (let i = 0; i < 9; i++) {
      const route = WALKER_ROUTES[i % WALKER_ROUTES.length];
      const segIndex = i % (route.length - 1);
      const segT = (i * 0.37) % 1;
      const a = route[segIndex];
      const b = route[segIndex + 1];
      this.walkers.push({
        waypoints: route,
        segIndex,
        segT,
        speed: 0.32 + (i % 4) * 0.06,
        shirtColor: SHIRT_PALETTE[i % SHIRT_PALETTE.length],
        hairColor: HAIR_PALETTE[i % HAIR_PALETTE.length],
        laneOffset: (i % 2 === 0 ? 1 : -1) * (10 + (i % 3) * 3),
        phase: i * 1.3,
        gx: Phaser.Math.Linear(a.gx, b.gx, segT),
        gy: Phaser.Math.Linear(a.gy, b.gy, segT),
        facingRight: true,
      });
    }
  }

  private initAmbientVehicles(): void {
    this.spawnAmbientVehicle('car_mint', [
      { gx: 0, gy: 3 },
      { gx: 7, gy: 3 },
      { gx: 0, gy: 3 },
    ]);
    this.spawnAmbientVehicle('car_amber', [
      { gx: 3, gy: 0 },
      { gx: 3, gy: 7 },
      { gx: 3, gy: 0 },
    ]);
    this.spawnAmbientVehicle('mini_bus', [
      { gx: 3, gy: 6 },
      { gx: 3, gy: 3 },
      { gx: 5, gy: 3 },
      { gx: 5, gy: 1 },
      { gx: 3, gy: 1 },
      { gx: 3, gy: 6 },
    ]);
  }

  private spawnAmbientVehicle(kind: VehicleKind, waypoints: GridCoord[]): void {
    const start = waypoints[0];
    this.vehicles.push({
      id: this.nextVehicleId++,
      kind,
      isEmergency: false,
      waypoints,
      segIndex: 0,
      segT: Math.random() * 0.6,
      speed: kind === 'mini_bus' ? 0.62 : 0.85 + Math.random() * 0.2,
      holdTimer: 0,
      returning: false,
      waterSpray: false,
      gx: start.gx,
      gy: start.gy,
      dirX: 1,
      dirY: 0,
      done: false,
    });
  }

  dispatchEmergencyVehicle(
    kind: 'fire_truck' | 'ambulance' | 'patrol_van',
    fromFacility: FacilityId,
    toCoord: GridCoord,
    opts?: { waterSpray?: boolean; holdSeconds?: number },
  ): void {
    // Limit simultaneous emergency vehicles for clean readability
    const emergencyCount = this.vehicles.filter((v) => v.isEmergency).length;
    if (emergencyCount >= 4) {
      const oldestIdx = this.vehicles.findIndex((v) => v.isEmergency);
      if (oldestIdx >= 0) this.vehicles.splice(oldestIdx, 1);
    }

    const startRoad = getFacilityRoadAccess(fromFacility);
    const path = findRoadPath(startRoad, toCoord);
    const start = path[0] ?? startRoad;

    this.vehicles.push({
      id: this.nextVehicleId++,
      kind,
      isEmergency: true,
      waypoints: path,
      segIndex: 0,
      segT: 0,
      speed: kind === 'fire_truck' ? 1.55 : kind === 'ambulance' ? 1.65 : 1.4,
      holdTimer: opts?.holdSeconds ?? 3.6,
      returning: false,
      waterSpray: Boolean(opts?.waterSpray),
      gx: start.gx,
      gy: start.gy,
      dirX: 1,
      dirY: 0,
      done: false,
    });
  }

  spawnBurst(
    kind: ParticleKind,
    x: number,
    y: number,
    count: number,
    colors: number[],
  ): void {
    if (this.particles.length > 220) return;
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
      const spd =
        kind === 'sparkle'
          ? 38 + Math.random() * 68
          : kind === 'dust'
            ? 18 + Math.random() * 40
            : kind === 'pebble'
              ? 30 + Math.random() * 45
              : 24 + Math.random() * 50;
      const vx = Math.cos(angle) * spd;
      const vy =
        kind === 'sparkle'
          ? Math.sin(angle) * spd * 0.6 - 52
          : kind === 'dust'
            ? Math.sin(angle) * spd * 0.5 - 18
            : Math.sin(angle) * spd * 0.6;
      const maxLife =
        kind === 'sparkle'
          ? 0.65 + Math.random() * 0.45
          : kind === 'dust'
            ? 0.55 + Math.random() * 0.4
            : 0.5 + Math.random() * 0.4;
      this.particles.push({
        kind,
        x: x + (Math.random() - 0.5) * 18,
        y: y + (Math.random() - 0.5) * 10,
        vx,
        vy,
        life: maxLife,
        maxLife,
        size: kind === 'sparkle' ? 6 + Math.random() * 5 : 5 + Math.random() * 6,
        color: colors[i % colors.length],
        rotation: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 6,
      });
    }
  }

  spawnSingleParticle(p: Omit<WorldParticle, 'life'>): void {
    if (this.particles.length > 240) return;
    this.particles.push({ ...p, life: p.maxLife });
  }

  update(
    dt: number,
    weather: WeatherState,
    blockedCoords: Set<string>,
    gridToIso: GridToIsoFn,
  ): void {
    const isStorm = weather === 'heavy_rain' || weather === 'typhoon_storm' || weather === 'blizzard';
    const isSnow = weather === 'snow' || weather === 'blizzard';

    // Update ambient walkers
    for (const w of this.walkers) {
      const speedMul = isSnow ? 0.68 : isStorm ? 1.5 : weather === 'rain' ? 1.25 : 1.0;
      const a = w.waypoints[w.segIndex];
      const b = w.waypoints[(w.segIndex + 1) % w.waypoints.length];
      const segLen = Math.max(0.01, Math.hypot(b.gx - a.gx, b.gy - a.gy));
      w.segT += (w.speed * speedMul * dt) / segLen;
      if (w.segT >= 1) {
        w.segT -= 1;
        w.segIndex = (w.segIndex + 1) % (w.waypoints.length - 1);
      }
      const ca = w.waypoints[w.segIndex];
      const cb = w.waypoints[w.segIndex + 1];
      w.gx = Phaser.Math.Linear(ca.gx, cb.gx, w.segT);
      w.gy = Phaser.Math.Linear(ca.gy, cb.gy, w.segT);
      const isoA = gridToIso(ca.gx, ca.gy);
      const isoB = gridToIso(cb.gx, cb.gy);
      w.facingRight = isoB.x >= isoA.x;
    }

    // Update vehicles
    this.ambientCarTimer += dt;
    for (const v of this.vehicles) {
      if (v.done) continue;
      if (v.waypoints.length < 2) {
        if (v.isEmergency) {
          v.holdTimer -= dt;
          if (v.holdTimer <= 0) v.done = true;
        }
        continue;
      }

      if (v.isEmergency && v.segIndex >= v.waypoints.length - 1) {
        v.holdTimer -= dt;
        // Fire truck sprays water arc while holding at scene
        if (v.waterSpray && v.holdTimer > 0 && Math.random() < dt * 24) {
          const iso = gridToIso(v.gx, v.gy);
          this.spawnSingleParticle({
            kind: 'water_jet',
            x: iso.x,
            y: iso.y - 14,
            vx: -28 + (Math.random() - 0.5) * 18,
            vy: -56 - Math.random() * 24,
            maxLife: 0.45,
            size: 3.5 + Math.random() * 2,
            color: 0x38bdf8,
            rotation: 0,
            vRot: 0,
          });
        }
        if (v.holdTimer <= 0) {
          if (!v.returning) {
            v.returning = true;
            v.waterSpray = false;
            v.waypoints = [...v.waypoints].reverse();
            v.segIndex = 0;
            v.segT = 0;
          } else {
            v.done = true;
          }
        }
        continue;
      }

      const a = v.waypoints[v.segIndex];
      const b = v.waypoints[v.segIndex + 1];
      if (!a || !b) {
        if (!v.isEmergency) {
          v.segIndex = 0;
          v.segT = 0;
        }
        continue;
      }

      // Ambient cars pause or turn back if next tile is blocked/flooded
      if (!v.isEmergency && blockedCoords.has(`${Math.round(b.gx)},${Math.round(b.gy)}`)) {
        v.waypoints = [...v.waypoints].reverse();
        v.segIndex = Math.max(0, v.waypoints.length - 2 - v.segIndex);
        v.segT = 1 - v.segT;
        continue;
      }

      const segLen = Math.max(0.01, Math.hypot(b.gx - a.gx, b.gy - a.gy));
      const speedMul = !v.isEmergency && isStorm ? 0.55 : 1.0;
      v.segT += (v.speed * speedMul * dt) / segLen;
      if (v.segT >= 1) {
        v.segT = 0;
        v.segIndex += 1;
        if (!v.isEmergency && v.segIndex >= v.waypoints.length - 1) {
          v.segIndex = 0;
        }
      }

      const ca = v.waypoints[Math.min(v.segIndex, v.waypoints.length - 1)];
      const cb = v.waypoints[Math.min(v.segIndex + 1, v.waypoints.length - 1)];
      v.gx = Phaser.Math.Linear(ca.gx, cb.gx, v.segT);
      v.gy = Phaser.Math.Linear(ca.gy, cb.gy, v.segT);
      if (cb.gx !== ca.gx || cb.gy !== ca.gy) {
        v.dirX = cb.gx - ca.gx;
        v.dirY = cb.gy - ca.gy;
      }
    }

    // Remove finished emergency vehicles
    this.vehicles = this.vehicles.filter((v) => !v.done);

    // Update particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rotation += p.vRot * dt;

      if (p.kind === 'sparkle') {
        p.vy += 45 * dt;
        p.vx *= 0.96;
      } else if (p.kind === 'water_jet') {
        p.vy += 170 * dt;
      } else if (p.kind === 'pebble') {
        p.vy += 120 * dt;
      } else if (p.kind === 'smoke') {
        p.vx += Math.sin(p.life * 6) * 8 * dt;
        p.size += 10 * dt;
      } else if (p.kind === 'dust') {
        p.size += 6 * dt;
      } else if (p.kind === 'splash') {
        p.size += 24 * dt;
      }
    }
  }

  /** Draw a cute animated miniature person at iso position (px, py) */
  drawMiniPerson(
    g: Phaser.GameObjects.Graphics,
    px: number,
    py: number,
    opts: {
      shirtColor: number;
      hairColor?: number;
      walkPhase: number;
      isMoving: boolean;
      hasUmbrella?: boolean;
      hasHelmet?: boolean;
      needsHelp?: boolean;
      scale?: number;
    },
  ): void {
    const s = opts.scale ?? 1;
    const bounce = opts.isMoving ? Math.abs(Math.sin(opts.walkPhase)) * 3.2 * s : 0;
    const legSwing = opts.isMoving ? Math.sin(opts.walkPhase) * 3.0 * s : 0;
    const armWave = opts.needsHelp ? Math.sin(opts.walkPhase * 1.8) * 5 * s : 0;

    // Ground shadow
    g.fillStyle(0x0f172a, 0.24);
    g.fillEllipse(px, py + 1 * s, 11 * s, 5 * s);

    const by = py - bounce;

    // Legs
    g.lineStyle(2.4 * s, 0x1e293b, 1);
    g.beginPath();
    g.moveTo(px - 1.8 * s, by - 5 * s);
    g.lineTo(px - 2.2 * s + legSwing, by);
    g.moveTo(px + 1.8 * s, by - 5 * s);
    g.lineTo(px + 2.2 * s - legSwing, by);
    g.strokePath();

    // Torso (cute rounded capsule)
    g.fillStyle(opts.shirtColor, 1);
    g.fillRoundedRect(px - 4.2 * s, by - 13 * s, 8.4 * s, 8.5 * s, 3 * s);
    g.lineStyle(1 * s, 0xffffff, 0.75);
    g.strokeRoundedRect(px - 4.2 * s, by - 13 * s, 8.4 * s, 8.5 * s, 3 * s);

    // Waving arms if needs help
    if (opts.needsHelp) {
      g.lineStyle(2.2 * s, 0xfde68a, 1);
      g.beginPath();
      g.moveTo(px - 4 * s, by - 11 * s);
      g.lineTo(px - 8 * s, by - 17 * s + armWave);
      g.moveTo(px + 4 * s, by - 11 * s);
      g.lineTo(px + 8 * s, by - 17 * s - armWave);
      g.strokePath();
    }

    // Head
    g.fillStyle(0xfed7aa, 1);
    g.fillCircle(px, by - 16.5 * s, 4.0 * s);

    // Hair or yellow safety helmet
    if (opts.hasHelmet) {
      g.fillStyle(0xfacc15, 1);
      g.fillEllipse(px, by - 18.6 * s, 9.2 * s, 5.2 * s);
      g.lineStyle(1 * s, 0xca8a04, 1);
      g.strokeEllipse(px, by - 18.6 * s, 9.2 * s, 5.2 * s);
    } else {
      g.fillStyle(opts.hairColor ?? 0x1e293b, 1);
      g.fillEllipse(px, by - 18.5 * s, 7.6 * s, 4.2 * s);
    }

    // Cute umbrella during rain
    if (opts.hasUmbrella) {
      g.lineStyle(1.4 * s, 0x475569, 1);
      g.beginPath();
      g.moveTo(px + 2 * s, by - 12 * s);
      g.lineTo(px + 2 * s, by - 23 * s);
      g.strokePath();
      g.fillStyle(0x38bdf8, 0.95);
      g.fillEllipse(px + 2 * s, by - 23 * s, 14 * s, 6.5 * s);
      g.lineStyle(1 * s, 0x0284c7, 1);
      g.strokeEllipse(px + 2 * s, by - 23 * s, 14 * s, 6.5 * s);
    }
  }

  /** Draw a cute isometric miniature vehicle (fire truck, ambulance, patrol van, or town car) */
  drawVehicle(
    g: Phaser.GameObjects.Graphics,
    v: TownVehicle,
    gridToIso: GridToIsoFn,
    pulseTime: number,
  ): void {
    const pos = gridToIso(v.gx, v.gy);
    const px = pos.x;
    const py = pos.y - 3;

    // Determine isometric screen direction for clean orientation
    const isoDir = gridToIso(v.dirX, v.dirY);
    const facingRight = isoDir.x >= 0;
    const flip = facingRight ? 1 : -1;

    const bob = Math.sin(pulseTime * 18 + v.id) * 0.9;

    // Ground shadow
    g.fillStyle(0x0f172a, 0.28);
    g.fillEllipse(px, py + 4, 34, 15);

    const cy = py + bob;

    // Palette per vehicle type
    let bodyCol = 0x38bdf8;
    let roofCol = 0xbae6fd;
    let stripeCol = 0xffffff;
    let isTall = false;

    if (v.kind === 'fire_truck') {
      bodyCol = 0xdc2626;
      roofCol = 0xfef2f2;
      stripeCol = 0xffffff;
      isTall = true;
    } else if (v.kind === 'ambulance') {
      bodyCol = 0xf8fafc;
      roofCol = 0xffffff;
      stripeCol = 0xef4444;
      isTall = true;
    } else if (v.kind === 'patrol_van') {
      bodyCol = 0x0284c7;
      roofCol = 0xe0f2fe;
      stripeCol = 0xfacc15;
      isTall = true;
    } else if (v.kind === 'mini_bus') {
      bodyCol = 0x10b981;
      roofCol = 0xd1fae5;
      stripeCol = 0xfef08a;
      isTall = true;
    } else if (v.kind === 'car_amber') {
      bodyCol = 0xf59e0b;
      roofCol = 0xfef3c7;
      stripeCol = 0xffffff;
    } else {
      bodyCol = 0x14b8a6;
      roofCol = 0xccfbf1;
      stripeCol = 0xffffff;
    }

    const w = isTall ? 28 : 23;
    const h = isTall ? 14 : 11;

    // Wheels
    g.fillStyle(0x1e293b, 1);
    g.fillCircle(px - 8, cy + 2, 3.6);
    g.fillCircle(px + 8, cy + 2, 3.6);
    g.fillStyle(0x94a3b8, 1);
    g.fillCircle(px - 8, cy + 2, 1.5);
    g.fillCircle(px + 8, cy + 2, 1.5);

    // Main body
    g.fillStyle(bodyCol, 1);
    g.fillRoundedRect(px - w / 2, cy - h, w, h, 4);
    g.lineStyle(1.4, 0x0f172a, 0.55);
    g.strokeRoundedRect(px - w / 2, cy - h, w, h, 4);

    // Roof highlight
    g.fillStyle(roofCol, 0.95);
    g.fillRoundedRect(px - w * 0.38, cy - h - (isTall ? 4 : 5), w * 0.76, 6, 3);

    // Side stripe
    g.fillStyle(stripeCol, 0.95);
    g.fillRect(px - w / 2 + 2, cy - h * 0.45, w - 4, 2.5);

    // Windshield on front side
    g.fillStyle(0x38bdf8, 0.9);
    g.fillRoundedRect(
      flip > 0 ? px + w * 0.14 : px - w * 0.42,
      cy - h + 2,
      w * 0.28,
      5,
      1.5,
    );

    // Fire truck roof ladder
    if (v.kind === 'fire_truck') {
      g.lineStyle(1.8, 0xe2e8f0, 1);
      g.beginPath();
      g.moveTo(px - 10, cy - h - 4);
      g.lineTo(px + 7, cy - h - 4);
      g.strokePath();
    }

    // Ambulance red cross on side
    if (v.kind === 'ambulance') {
      g.fillStyle(0xdc2626, 1);
      g.fillRect(px - 4, cy - h + 3, 6, 2);
      g.fillRect(px - 2, cy - h + 1, 2, 6);
    }

    // Flashing emergency siren light!
    if (v.isEmergency) {
      const flashA = Math.sin(pulseTime * 20 + v.id) > 0;
      const sirenCol = v.kind === 'patrol_van' ? (flashA ? 0xfacc15 : 0x38bdf8) : flashA ? 0xff2222 : 0xfef08a;
      g.fillStyle(sirenCol, 0.35);
      g.fillCircle(px, cy - h - 6, flashA ? 11 : 7);
      g.fillStyle(sirenCol, 1);
      g.fillCircle(px, cy - h - 6, 3.2);
    }
  }

  drawAmbientWalkers(
    g: Phaser.GameObjects.Graphics,
    gridToIso: GridToIsoFn,
    pulseTime: number,
    weather: WeatherState,
  ): void {
    const isRainy = weather === 'rain' || weather === 'heavy_rain' || weather === 'typhoon_storm';
    // Fewer pedestrians outside during extreme typhoon or blizzard
    const count = weather === 'typhoon_storm' || weather === 'blizzard' ? 3 : this.walkers.length;
    for (let i = 0; i < count; i++) {
      const w = this.walkers[i];
      const pos = gridToIso(w.gx, w.gy);
      this.drawMiniPerson(g, pos.x + w.laneOffset, pos.y + w.laneOffset * 0.35, {
        shirtColor: w.shirtColor,
        hairColor: w.hairColor,
        walkPhase: pulseTime * 11 + w.phase,
        isMoving: true,
        hasUmbrella: isRainy,
        scale: 0.88,
      });
    }
  }

  drawVehicles(
    g: Phaser.GameObjects.Graphics,
    gridToIso: GridToIsoFn,
    pulseTime: number,
  ): void {
    // Sort by depth (gx + gy) so nearer vehicles draw in front
    const sorted = [...this.vehicles].sort((a, b) => a.gx + a.gy - (b.gx + b.gy));
    for (const v of sorted) {
      this.drawVehicle(g, v, gridToIso, pulseTime);
    }
  }

  drawParticles(g: Phaser.GameObjects.Graphics): void {
    for (const p of this.particles) {
      const ratio = Phaser.Math.Clamp(p.life / p.maxLife, 0, 1);
      if (p.kind === 'sparkle') {
        const s = p.size * (0.4 + 0.6 * ratio);
        g.fillStyle(p.color, ratio);
        g.beginPath();
        g.moveTo(p.x, p.y - s);
        g.lineTo(p.x + s * 0.45, p.y - s * 0.45);
        g.lineTo(p.x + s, p.y);
        g.lineTo(p.x + s * 0.45, p.y + s * 0.45);
        g.lineTo(p.x, p.y + s);
        g.lineTo(p.x - s * 0.45, p.y + s * 0.45);
        g.lineTo(p.x - s, p.y);
        g.lineTo(p.x - s * 0.45, p.y - s * 0.45);
        g.closePath();
        g.fillPath();
      } else if (p.kind === 'splash') {
        g.lineStyle(1.6, p.color, ratio * 0.7);
        g.strokeEllipse(p.x, p.y, p.size * 2, p.size);
      } else if (p.kind === 'flame') {
        g.fillStyle(p.color, ratio * 0.92);
        g.fillEllipse(p.x, p.y, p.size * 1.1, p.size * 1.65);
      } else if (p.kind === 'smoke' || p.kind === 'dust') {
        g.fillStyle(p.color, ratio * 0.55);
        g.fillCircle(p.x, p.y, p.size);
      } else if (p.kind === 'leaf') {
        g.fillStyle(p.color, ratio * 0.9);
        g.fillEllipse(p.x, p.y, p.size * 1.5, p.size * 0.7);
      } else if (p.kind === 'spark') {
        g.lineStyle(2, p.color, ratio);
        g.beginPath();
        g.moveTo(p.x - p.size, p.y);
        g.lineTo(p.x + p.size, p.y - p.size * 0.6);
        g.strokePath();
      } else {
        // pebble or water_jet
        g.fillStyle(p.color, ratio * 0.95);
        g.fillCircle(p.x, p.y, p.size);
      }
    }
  }
}
