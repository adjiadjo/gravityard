// vehicles.js — GRAVITYARD vehicle parts: wheels, thrusters, balloons.
//
// Live parts the player attaches to structure nodes. The engine owns the
// simulation step; this kit owns the parts' state and the forces they apply
// each frame (thruster burn and balloon lift are applied here through the
// PhysicsPort so the behaviour is identical whatever engine sits underneath).
//
// PhysicsPort additions used here (see structures.js for the base interface):
//   addWheel(x, y, radius, { motor, torque, axlePointId }) -> wheelId
//   addThruster(pointId, { angle, thrust, fuel }) -> thrusterId
//   addBalloon(pointId, { lift }) -> balloonId
//   getWheel(id) -> { x, y, radius, spinning } | undefined
//   getBalloon(id) -> { lift, popped } | undefined
//   applyForce(pointId, fx, fy) -> void
//   drainEvents() -> [{ type, ... }]  // 'balloon-pop' { balloonId },
//                                     // 'wheel-break' { wheelId }

export const VEHICLE_PARTS = {
  WHEEL: { id: 'WHEEL', name: 'Wheel', cost: 120 },
  THRUSTER: { id: 'THRUSTER', name: 'Thruster', cost: 200 },
  BALLOON: { id: 'BALLOON', name: 'Balloon', cost: 90 },
};

// A wheel rolls on the ground and, with a motor, drives the structure it is
// bolted to. Torque 1.0 is a stock motor; 2.0 is a tuned motor.
export const WHEEL_RADIUS = 16;
export const WHEEL_TORQUE = 1.0;

// A thruster burns fuel for a fixed time and pushes its node along its angle.
// thrust is force in newtons, fuel is seconds of burn.
export const THRUSTER_THRUST = 900;
export const THRUSTER_FUEL = 5;

// A balloon lifts its node straight up until it pops (over-strain event from
// the engine) or the player cuts it loose. lift is upward force in newtons.
export const BALLOON_LIFT = 700;

export class VehicleKit {
  constructor(world, structure) {
    this.world = world;
    this.structure = structure;
    this.wheels = new Map(); // id -> { id, nodeId, radius, motor, torque, worldId }
    this.thrusters = new Map(); // id -> { id, nodeId, angle, thrust, fuel, fuelLeft, throttle, flame, worldId }
    this.balloons = new Map(); // id -> { id, nodeId, lift, popped, worldId }
    this.nextWheel = 1;
    this.nextThruster = 1;
    this.nextBalloon = 1;
  }

  // -- wheels ---------------------------------------------------------------

  // Bolt a wheel to a structure node. The wheel's axle is the node, so the
  // structure rolls (or is dragged) on it. Returns the wheel id, or null
  // when the node does not exist.
  attachWheel(nodeId, { radius = WHEEL_RADIUS, motor = true, torque = WHEEL_TORQUE } = {}) {
    const node = this.structure.getNode(nodeId);
    if (!node) return null;
    const id = `w${this.nextWheel++}`;
    const worldId = this.world.addWheel(node.x, node.y, radius, {
      motor, torque, axlePointId: node.worldId,
    });
    this.wheels.set(id, { id, nodeId, radius, motor, torque, worldId });
    return id;
  }

  // -- thrusters ------------------------------------------------------------

  // Bolt a thruster to a structure node. angle is radians, 0 = pointing
  // right, -PI/2 = pointing up. The thruster fires while throttle > 0 and
  // fuel remains; flame is 0..1 for the renderer. Returns the thruster id,
  // or null when the node does not exist.
  attachThruster(nodeId, { angle = -Math.PI / 2, thrust = THRUSTER_THRUST, fuel = THRUSTER_FUEL } = {}) {
    const node = this.structure.getNode(nodeId);
    if (!node) return null;
    const id = `t${this.nextThruster++}`;
    const worldId = this.world.addThruster(node.worldId, { angle, thrust, fuel });
    this.thrusters.set(id, {
      id, nodeId, angle, thrust, fuel, fuelLeft: fuel,
      throttle: 1, flame: 0, worldId,
    });
    return id;
  }

  // Set a thruster's throttle, 0 (off) to 1 (full burn).
  setThrottle(id, value) {
    const thruster = this.thrusters.get(id);
    if (!thruster) return false;
    thruster.throttle = Math.max(0, Math.min(1, value));
    return true;
  }

  // -- balloons -------------------------------------------------------------

  // Tie a balloon to a structure node. It lifts until it pops (the engine
  // reports 'balloon-pop' when its rope is over-strained) or is cut loose.
  // Returns the balloon id, or null when the node does not exist.
  attachBalloon(nodeId, { lift = BALLOON_LIFT } = {}) {
    const node = this.structure.getNode(nodeId);
    if (!node) return null;
    const id = `l${this.nextBalloon++}`;
    const worldId = this.world.addBalloon(node.worldId, { lift });
    this.balloons.set(id, { id, nodeId, lift, popped: false, worldId });
    return id;
  }

  // -- removal --------------------------------------------------------------

  // Cut a vehicle part loose by id. Returns true when something was removed.
  removePart(id) {
    if (this.wheels.has(id)) {
      this.world.removePart(this.wheels.get(id).worldId);
      this.wheels.delete(id);
      return true;
    }
    if (this.thrusters.has(id)) {
      this.world.removePart(this.thrusters.get(id).worldId);
      this.thrusters.delete(id);
      return true;
    }
    if (this.balloons.has(id)) {
      this.world.removePart(this.balloons.get(id).worldId);
      this.balloons.delete(id);
      return true;
    }
    return false;
  }

  // -- per-frame update -----------------------------------------------------

  // Apply thruster burn and balloon lift for one frame, and pick up pop
  // events from the engine. Call once per simulation step, before world.step.
  //
  // Integration note: the forces themselves are owned by the engine
  // (engine.js applies thruster thrust from the world thruster's .on /
  // .power — synced by gameplay.js — and balloon lift from the balloon's
  // anchor). This kit only burns fuel, tracks flame state, and picks up
  // pop events, so a force is never applied twice.
  update(dt) {
    for (const thruster of this.thrusters.values()) {
      if (thruster.fuelLeft <= 0 || thruster.throttle <= 0) {
        thruster.flame = 0;
        continue;
      }
      const node = this.structure.getNode(thruster.nodeId);
      if (!node) { thruster.flame = 0; continue; }
      const burn = Math.min(dt, thruster.fuelLeft);
      thruster.fuelLeft -= burn;
      thruster.flame = thruster.throttle;
    }
    // Balloon-pop events carry the world's balloon id, not the kit's, so
    // match on worldId.
    for (const event of this.world.drainEvents()) {
      if (event.type === 'balloon-pop') {
        for (const balloon of this.balloons.values()) {
          if (balloon.worldId === event.balloonId) balloon.popped = true;
        }
      }
    }
  }

  // -- cost and counts ------------------------------------------------------

  // Total cost of all attached vehicle parts in dollars.
  cost() {
    let total = 0;
    total += this.wheels.size * VEHICLE_PARTS.WHEEL.cost;
    total += this.thrusters.size * VEHICLE_PARTS.THRUSTER.cost;
    total += this.balloons.size * VEHICLE_PARTS.BALLOON.cost;
    return total;
  }

  counts() {
    return {
      wheels: this.wheels.size,
      thrusters: this.thrusters.size,
      balloons: this.balloons.size,
    };
  }

  // -- save / load ----------------------------------------------------------

  serialize() {
    return {
      version: 1,
      wheels: [...this.wheels.values()].map((w) => ({
        id: w.id, nodeId: w.nodeId, radius: w.radius, motor: w.motor, torque: w.torque,
      })),
      thrusters: [...this.thrusters.values()].map((t) => ({
        id: t.id, nodeId: t.nodeId, angle: t.angle, thrust: t.thrust, fuel: t.fuel,
      })),
      balloons: [...this.balloons.values()].map((b) => ({
        id: b.id, nodeId: b.nodeId, lift: b.lift,
      })),
    };
  }

  rebuildFrom(data) {
    for (const wheel of [...this.wheels.values()]) this.removePart(wheel.id);
    for (const thruster of [...this.thrusters.values()]) this.removePart(thruster.id);
    for (const balloon of [...this.balloons.values()]) this.removePart(balloon.id);
    this.nextWheel = 1;
    this.nextThruster = 1;
    this.nextBalloon = 1;
    for (const w of data.wheels ?? []) {
      if (this.attachWheel(w.nodeId, w)) this.renumber(w.id, 'wheel');
    }
    for (const t of data.thrusters ?? []) {
      if (this.attachThruster(t.nodeId, t)) this.renumber(t.id, 'thruster');
    }
    for (const b of data.balloons ?? []) {
      if (this.attachBalloon(b.nodeId, b)) this.renumber(b.id, 'balloon');
    }
  }

  // Keep saved ids stable after a load (attach* mints fresh ids).
  renumber(savedId, kind) {
    const map = kind === 'wheel' ? this.wheels
      : kind === 'thruster' ? this.thrusters : this.balloons;
    const entries = [...map.values()];
    const part = entries[entries.length - 1];
    if (!part || part.id === savedId) return;
    map.delete(part.id);
    part.id = savedId;
    map.set(savedId, part);
    const num = Number(savedId.slice(1));
    if (kind === 'wheel') this.nextWheel = Math.max(this.nextWheel, num + 1);
    if (kind === 'thruster') this.nextThruster = Math.max(this.nextThruster, num + 1);
    if (kind === 'balloon') this.nextBalloon = Math.max(this.nextBalloon, num + 1);
  }
}

// Convenience factory used by the game wiring.
export function createVehicleKit(world, structure) {
  return new VehicleKit(world, structure);
}
