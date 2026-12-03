// Key-light tint from hue angle in radians, lifted toward white so specular stays luminous.
vec3 relightTint(float hueRad) {
  vec3 wheel = 0.5 + 0.5 * cos(hueRad - vec3(0.0, 2.0943951, 4.1887902));
  return mix(vec3(1.0), wheel, 0.65);
}

