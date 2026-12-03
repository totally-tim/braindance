  if (relight > 0.0) {
    vec3 rlTint = relightTint(relightHue);
    vec3 rlLit = col * (relightAmbient + vRelight.x * rlTint) + rlTint * vRelight.y;
    col = mix(col, rlLit, relight);
  }
