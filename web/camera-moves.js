import { Quaternion, Vector3 } from 'three';

const moves = new Map([
  ['push', { segments: 1, amount: 0.18 }],
  ['reveal', { segments: 2, amount: 0.24 }],
  ['arc', { segments: 4, amount: Math.PI / 7 }],
]);

const MIN_DURATION = 0.25;
const FULL_MOVE_SECONDS = 2;
const MIN_FOCUS_DEPTH = 0.1;
const ARC_POLE_LIMIT_SQ = Math.sin(Math.PI / 9) ** 2;

const finiteArray = (values, length) => (
  Array.isArray(values) && values.length === length && Array.from(values).every(Number.isFinite)
);

/** Author ordinary camera keys in program seconds from the free camera and its orbit focus. */
export function cameraMoveKeys(kind, pose, target, start, end) {
  const move = moves.get(kind);
  if (!move || !Number.isFinite(start) || !Number.isFinite(end) || start < 0) return [];
  const duration = end - start;
  // Subtraction of two frame times can round a quarter second down.
  if (duration < MIN_DURATION - 1e-9) return [];
  if (!finiteArray(pose?.position, 3) || !finiteArray(pose?.quaternion, 4) || !finiteArray(target, 3)) return [];
  const { fov } = pose;
  if (!Number.isFinite(fov) || fov <= 0 || fov >= 180) return [];
  if (Math.abs(Math.hypot(...pose.quaternion) - 1) > 1e-3) return [];

  const position = new Vector3().fromArray(pose.position);
  const orientation = new Quaternion().fromArray(pose.quaternion).normalize();
  const radial = position.clone().sub(new Vector3().fromArray(target));
  const distance = Math.hypot(...radial.toArray());
  if (!Number.isFinite(distance) || distance < MIN_FOCUS_DEPTH) return [];
  radial.multiplyScalar(1 / distance);
  const backward = new Vector3(0, 0, 1).applyQuaternion(orientation);
  if (backward.dot(radial) * distance < MIN_FOCUS_DEPTH) return [];

  const pole = new Vector3(0, 1, 0);
  const right = new Vector3();
  if (kind !== 'push') {
    const screenRight = new Vector3(1, 0, 0).applyQuaternion(orientation);
    right.crossVectors(pole, radial);
    // A world-up orbit barely travels at a pole. Use the shot's sideways axis there.
    if (kind === 'reveal' || right.lengthSq() < ARC_POLE_LIMIT_SQ) {
      pole.crossVectors(radial, screenRight);
      if (pole.lengthSq() < 1e-12) return [];
      pole.normalize();
      right.crossVectors(pole, radial);
    }
    if (kind === 'arc' && right.dot(screenRight) < 0) pole.negate();
  }

  const travel = move.amount * Math.min(1, duration / FULL_MOVE_SECONDS);
  const keys = [{ t: start, value: { position: position.toArray(), quaternion: orientation.toArray(), fov } }];
  for (let i = 1; i <= move.segments; i++) {
    const progress = i / move.segments;
    const t = i === move.segments ? end : start + duration * progress;
    const amount = travel * progress;
    const offset = radial.clone();
    const turn = new Quaternion();
    if (kind === 'push') {
      offset.multiplyScalar(1 - amount);
    } else if (kind === 'reveal') {
      offset.addScaledVector(right, amount);
      turn.setFromAxisAngle(pole, Math.atan(amount));
    } else {
      offset.applyAxisAngle(pole, amount);
      turn.setFromAxisAngle(pole, amount);
    }

    const point = offset.sub(radial).multiplyScalar(distance).add(position).toArray();
    const previous = keys.at(-1);
    if (t <= previous.t || !point.every(Number.isFinite)) return [];
    if (point.every((x, axis) => x === previous.value.position[axis])) return [];
    // Carry the starting composition with the sightline, including its roll and off-centre focus.
    const quaternion = turn.multiply(orientation).normalize().toArray();
    keys.push({ t, value: { position: point, quaternion, fov } });
  }
  return keys;
}
