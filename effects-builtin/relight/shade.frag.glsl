  if (relight > 0.0) {
    vec3 rlN = normalize(vRelightNormal);
    vec3 rlV = normalize(-vRelightPos);
    float rlCosEl = cos(relightElevation);
    vec3 rlDirL = normalize(vec3(
      rlCosEl * sin(relightAzimuth),
      sin(relightElevation),
      rlCosEl * cos(relightAzimuth)
    ));
    vec3 rlL = normalize(mix(rlDirL, rlV, relightFlashlight));
    float rlDist = max(0.25, length(vRelightPos));
    float rlCone = smoothstep(0.55, 0.96, max(0.0, rlV.z));
    float rlAtten = mix(1.0, rlCone * clamp(4.5 / (rlDist * rlDist), 0.15, 2.2), relightFlashlight);
    float rlDiff = max(dot(rlN, rlL), 0.0);
    vec3 rlH = normalize(rlL + rlV);
    float rlSpec = pow(max(dot(rlN, rlH), 0.0), 32.0) * relightSpecular;
    vec3 rlTint = relightTint(relightHue);
    vec3 rlLit = col * (relightAmbient + rlDiff * rlTint * rlAtten) + rlTint * (rlSpec * 0.45 * rlAtten);
    col = mix(col, rlLit, relight);
  }
