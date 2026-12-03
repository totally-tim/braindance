  if (infrared > 0.0) {
    // Active 850nm IR return: co-located inverse-square falloff modulated by grazing-angle edge
    // response and underlying luminance, compressed into a high-contrast silver-nitrate curve.
    float irDist = max(0.35, vDepth);
    float irAtten = pow(1.5 / irDist, infraredFalloff * 1.4);
    float irLum = clamp(dot(col, vec3(0.299, 0.587, 0.114)), 0.0, 1.5);
    float irAlbedo = mix(0.68, irLum, 0.55);
    float irIncidence = clamp(1.0 - 0.55 * vEdge, 0.25, 1.0);
    float irSignal = clamp(irAlbedo * irIncidence * irAtten, 0.0, 3.0);
    float irCompressed = irSignal / (1.0 + irSignal * 0.45);
    float irTone = clamp((irCompressed - 0.5) * infraredContrast + 0.5, 0.0, 1.0);
    float irHot = smoothstep(0.62, 1.0, irTone) * infraredGlow;
    vec3 irSilver = mix(vec3(0.02, 0.03, 0.045), vec3(0.88, 0.94, 0.98), irTone)
      + vec3(0.75, 0.92, 1.0) * (irHot * 0.55)
      + vec3(0.35, 0.45, 0.52) * (vEdge * 0.15 * irTone);
    col = mix(col, irSilver, infrared);
  }
