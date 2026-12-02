import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { cameraMoveKeys } from '../web/camera-moves.js';
import { hermite, tangentAt } from '../web/curve.js';

const moves = ['push', 'reveal', 'arc'];
const subject = [0, 0, 0];
const straight = { position: [0, 0, 4], quaternion: [0, 0, 0, 1], fov: 50 };
const vector = (xyz) => new Vector3().fromArray(xyz);
const rotation = (xyzw) => new Quaternion().fromArray(xyzw);

function near(actual, expected, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
}

function poseAtFocus(position, focus, up, roll = 0) {
  const camera = new PerspectiveCamera(50);
  camera.position.fromArray(position);
  camera.up.fromArray(up);
  camera.lookAt(vector(focus));
  camera.rotateZ(roll);
  return { position, quaternion: camera.quaternion.toArray(), fov: camera.fov };
}

function project(pose, point) {
  const camera = new PerspectiveCamera(pose.fov, 16 / 9, 0.05, 60);
  camera.position.fromArray(pose.position);
  camera.quaternion.fromArray(pose.quaternion);
  camera.updateMatrixWorld();
  return vector(point).project(camera);
}

test('push moves down the sightline and increases the subject size at a fixed lens', () => {
  const end = cameraMoveKeys('push', straight, subject, 3, 6).at(-1).value;
  const upper = [0, 0.5, 0];
  near(end.position[0], 0);
  near(end.position[1], 0);
  assert.ok(end.position[2] > 2.8 && end.position[2] < 3.6, `push stopped at ${end.position[2]} m`);
  assert.deepEqual(end.quaternion, straight.quaternion);
  assert.equal(end.fov, 50);
  near(project(end, subject).y, 0);
  assert.ok(project(end, upper).y > 1.1 * project(straight, upper).y);
});

test('reveal trucks screen-right, with foreground and background separating around the focus', () => {
  const end = cameraMoveKeys('reveal', straight, subject, 1, 3).at(-1).value;
  assert.ok(end.position[0] > 0.5 && end.position[0] < 1.5, `reveal stopped at ${end.position[0]} m`);
  near(end.position[1], 0);
  near(end.position[2], straight.position[2]);
  near(project(end, subject).x, 0);
  const foreground = [0, 0, 2];
  const background = [0, 0, -4];
  near(project(straight, foreground).x, 0);
  near(project(straight, background).x, 0);
  assert.ok(project(end, foreground).x < -0.15, 'foreground should move left of the focus');
  assert.ok(project(end, background).x > 0.1, 'background should move right of the focus');
});

test('arc keeps its radius, height and view through the editor’s Hermite and slerp interpolation', () => {
  const focus = [1, 2, -3];
  const start = poseAtFocus([1, 4, 1], focus, [0, 1, 0]);
  const keys = cameraMoveKeys('arc', start, focus, 4, 7);
  assert.ok(keys.length >= 3, 'an arc needs interior keys to keep its radius');
  const radius = vector(start.position).distanceTo(vector(focus));
  let lastAngle = -Infinity;

  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    for (let sample = 0; sample <= 10; sample++) {
      const u = sample / 10;
      const position = a.value.position.map((value, axis) => hermite(
        value, b.value.position[axis], tangentAt(keys, i, axis), tangentAt(keys, i + 1, axis), b.t - a.t, u,
      ));
      const quaternion = rotation(a.value.quaternion).slerp(rotation(b.value.quaternion), u).toArray();
      const pose = { position, quaternion, fov: a.value.fov };
      near(vector(position).distanceTo(vector(focus)), radius, radius * 0.002);
      near(position[1], start.position[1]);
      const pixel = project(pose, focus);
      near(pixel.x, 0, 0.025);
      near(pixel.y, 0, 0.025);
      near(vector([1, 0, 0]).applyQuaternion(rotation(quaternion)).y, 0);
      const angle = Math.atan2(position[0] - focus[0], position[2] - focus[2]);
      assert.ok(angle >= lastAngle - 1e-12, 'the arc should not reverse between keys');
      lastAngle = angle;
    }
  }
  assert.ok(lastAngle > Math.PI / 12 && lastAngle < Math.PI / 5, `arc turned ${lastAngle} rad`);
});

test('looking straight up or down still produces a useful arc and a screen-right reveal', () => {
  for (const height of [-4, 4]) {
    for (const offset of [-1e-7, 0, 1e-7]) {
      const start = poseAtFocus([offset, height, 0], subject, [0, 0, -1], 0.3);
      const screenRight = vector([1, 0, 0]).applyQuaternion(rotation(start.quaternion));
      for (const kind of ['reveal', 'arc']) {
        const keys = cameraMoveKeys(kind, start, subject, 0, 3);
        const displacement = vector(keys.at(-1).value.position).sub(vector(start.position));
        assert.ok(displacement.dot(screenRight) > 0.5, `${kind} barely moved at height ${height}, offset ${offset}`);
        let previous = rotation(start.quaternion);
        for (const { value } of keys) {
          const orientation = rotation(value.quaternion);
          near(orientation.length(), 1);
          assert.ok(previous.dot(orientation) > 0.99, `${kind} turned abruptly at the pole`);
          previous = orientation;
          const pixel = project(value, subject);
          near(pixel.x, 0);
          near(pixel.y, 0);
        }
      }
    }
  }
});

test('every move preserves the initial framing, including an offset focus, roll and lens', () => {
  const start = poseAtFocus([2, 1, 4], subject, [0, 1, 0], 0.35);
  start.fov = 63;
  const focus = [0.4, 0.2, 0];
  const before = project(start, focus);
  assert.ok(Math.hypot(before.x, before.y) > 0.05, 'test needs an off-centre focus');
  for (const kind of moves) {
    const keys = cameraMoveKeys(kind, start, focus, 0.4, 3.9);
    assert.deepEqual(keys[0].value.position, start.position);
    near(rotation(keys[0].value.quaternion).dot(rotation(start.quaternion)), 1);
    assert.equal(keys[0].t, 0.4);
    assert.equal(keys.at(-1).t, 3.9);
    for (const { value } of keys) {
      assert.equal(value.fov, start.fov);
      const projected = project(value, focus);
      near(projected.x, before.x);
      near(projected.y, before.y);
    }
  }
});

test('short valid ranges travel less and keep distinct key times', () => {
  for (const kind of moves) {
    // At 24 fps these times are six frames apart, with the subtraction rounding below 0.25 s.
    const short = cameraMoveKeys(kind, straight, subject, 5 / 24, 11 / 24);
    const full = cameraMoveKeys(kind, straight, subject, 5 / 24, 53 / 24);
    assert.ok(short.length >= 2, `${kind} refused a quarter-second range at 24 fps`);
    const displacement = (keys) => vector(keys.at(-1).value.position).distanceTo(vector(straight.position));
    assert.ok(displacement(short) > 0 && displacement(short) < displacement(full) / 2);
    assert.ok(short.slice(1).every(({ t }, i) => t - short[i].t > 1 / 24));
    assert.deepEqual(cameraMoveKeys(kind, straight, subject, 0.5, 0.74), []);
  }
});

test('the editor’s 15 cm focus remains usable for all three moves', () => {
  const focus = [0, 0, 3.85];
  for (const kind of moves) {
    const keys = cameraMoveKeys(kind, straight, focus, 0, 2);
    const end = keys.at(-1).value;
    assert.ok(vector(end.position).distanceTo(vector(straight.position)) > 0.01, kind);
    const pixel = project(end, focus);
    near(pixel.x, 0);
    near(pixel.y, 0);
    assert.ok(pixel.z > -1 && pixel.z < 1, `${kind} put the focus beyond the camera’s clip planes`);
  }
});

test('malformed or degenerate inputs return no keys', () => {
  for (const [kind, pose, focus, start, end] of [
    ['diagonal', straight, subject, 0, 2],
    ['push', null, subject, 0, 2],
    ['push', { ...straight, position: [0, , 4] }, subject, 0, 2],
    ['push', { ...straight, position: [0, 0, NaN] }, subject, 0, 2],
    ['push', { ...straight, quaternion: [0, 0, 0, 0] }, subject, 0, 2],
    ['push', { ...straight, quaternion: [0, 0, 0, 2] }, subject, 0, 2],
    ['push', { ...straight, quaternion: [0, 0, 0, Infinity] }, subject, 0, 2],
    ...[undefined, 0, 180, NaN, '50'].map((fov) => ['push', { ...straight, fov }, subject, 0, 2]),
    ...[null, [0, 0], [0, , 0], [0, 0, Infinity]].map((focus) => ['arc', straight, focus, 0, 2]),
    ...[[0, 0, 4], [0, 0, 4 - 1e-12], [0, 0, 5], [5, 0, 3.99]].map((focus) => ['arc', straight, focus, 0, 2]),
    ...[[0, 0], [2, 1], [-1, 1], [NaN, 2], [0, Infinity], ['0', 2], [2 ** 52, 2 ** 52 + 1]]
      .map(([start, end]) => ['arc', straight, subject, start, end]),
    ['push', { ...straight, position: [0, 0, Number.MAX_VALUE] }, [0, 0, -Number.MAX_VALUE], 0, 2],
    ['reveal', { ...straight, position: [Number.MAX_VALUE, 0, 4] }, [Number.MAX_VALUE, 0, 0], 0, 2],
  ]) {
    assert.deepEqual(cameraMoveKeys(kind, pose, focus, start, end), [], `${kind}: ${JSON.stringify([pose, focus, start, end])}`);
  }
});

test('authoring reads frozen inputs and returns fresh pose arrays on every call', () => {
  const start = Object.freeze({
    position: Object.freeze([...straight.position]),
    quaternion: Object.freeze([...straight.quaternion]),
    fov: 50,
  });
  const focus = Object.freeze([...subject]);
  const keys = cameraMoveKeys('arc', start, focus, 0, 2);
  const again = cameraMoveKeys('arc', start, focus, 0, 2);
  assert.deepEqual(keys, again);
  keys[0].value.position[0] = 20;
  keys[0].value.quaternion[3] = 0;
  assert.deepEqual(again[0].value, start);
});
