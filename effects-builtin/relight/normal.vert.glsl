  if (relight > 0.0) {
    vec3 rlSensorN = vec3(0.0, 0.0, 1.0);
    if (aSlot <= 0.5) {
      ivec2 rlMaxPx = ivec2(resolution) - 1;
      float rlMm0 = z * 1000.0;
      float rlGap = max(edgeTol, 60.0);

      ivec2 rlPxL = clamp(px + ivec2(-1, 0), ivec2(0), rlMaxPx);
      ivec2 rlPxR = clamp(px + ivec2(1, 0), ivec2(0), rlMaxPx);
      ivec2 rlPxU = clamp(px + ivec2(0, -1), ivec2(0), rlMaxPx);
      ivec2 rlPxD = clamp(px + ivec2(0, 1), ivec2(0), rlMaxPx);

      float rlL = float(texelFetch(depthCurr, rlPxL, 0).r);
      float rlR = float(texelFetch(depthCurr, rlPxR, 0).r);
      float rlU = float(texelFetch(depthCurr, rlPxU, 0).r);
      float rlD = float(texelFetch(depthCurr, rlPxD, 0).r);

      bool rlOkL = rlPxL.x != px.x && rlL > 0.0 && abs(rlL - rlMm0) < rlGap;
      bool rlOkR = rlPxR.x != px.x && rlR > 0.0 && abs(rlR - rlMm0) < rlGap;
      bool rlOkU = rlPxU.y != px.y && rlU > 0.0 && abs(rlU - rlMm0) < rlGap;
      bool rlOkD = rlPxD.y != px.y && rlD > 0.0 && abs(rlD - rlMm0) < rlGap;

      vec3 rlTx = vec3(0.0);
      bool rlHasX = false;
      if (rlOkL && rlOkR) {
        float rlZR = rlR * 0.001;
        float rlZL = rlL * 0.001;
        vec3 rlPR = vec3(-(float(rlPxR.x) + 0.5 - center.x) / focal.x * rlZR, -(float(rlPxR.y) + 0.5 - center.y) / focal.y * rlZR, -rlZR);
        vec3 rlPL = vec3(-(float(rlPxL.x) + 0.5 - center.x) / focal.x * rlZL, -(float(rlPxL.y) + 0.5 - center.y) / focal.y * rlZL, -rlZL);
        rlTx = rlPR - rlPL;
        rlHasX = true;
      } else if (rlOkR) {
        float rlZR = rlR * 0.001;
        vec3 rlPR = vec3(-(float(rlPxR.x) + 0.5 - center.x) / focal.x * rlZR, -(float(rlPxR.y) + 0.5 - center.y) / focal.y * rlZR, -rlZR);
        rlTx = rlPR - p0;
        rlHasX = true;
      } else if (rlOkL) {
        float rlZL = rlL * 0.001;
        vec3 rlPL = vec3(-(float(rlPxL.x) + 0.5 - center.x) / focal.x * rlZL, -(float(rlPxL.y) + 0.5 - center.y) / focal.y * rlZL, -rlZL);
        rlTx = p0 - rlPL;
        rlHasX = true;
      }

      vec3 rlTy = vec3(0.0);
      bool rlHasY = false;
      if (rlOkU && rlOkD) {
        float rlZD = rlD * 0.001;
        float rlZU = rlU * 0.001;
        vec3 rlPD = vec3(-(float(rlPxD.x) + 0.5 - center.x) / focal.x * rlZD, -(float(rlPxD.y) + 0.5 - center.y) / focal.y * rlZD, -rlZD);
        vec3 rlPU = vec3(-(float(rlPxU.x) + 0.5 - center.x) / focal.x * rlZU, -(float(rlPxU.y) + 0.5 - center.y) / focal.y * rlZU, -rlZU);
        rlTy = rlPD - rlPU;
        rlHasY = true;
      } else if (rlOkD) {
        float rlZD = rlD * 0.001;
        vec3 rlPD = vec3(-(float(rlPxD.x) + 0.5 - center.x) / focal.x * rlZD, -(float(rlPxD.y) + 0.5 - center.y) / focal.y * rlZD, -rlZD);
        rlTy = rlPD - p0;
        rlHasY = true;
      } else if (rlOkU) {
        float rlZU = rlU * 0.001;
        vec3 rlPU = vec3(-(float(rlPxU.x) + 0.5 - center.x) / focal.x * rlZU, -(float(rlPxU.y) + 0.5 - center.y) / focal.y * rlZU, -rlZU);
        rlTy = p0 - rlPU;
        rlHasY = true;
      }

      if (rlHasX && rlHasY) {
        vec3 rlRawN = cross(rlTx, rlTy);
        float rlLenN = length(rlRawN);
        if (rlLenN > 1e-6) {
          rlSensorN = rlRawN / rlLenN;
          if (dot(rlSensorN, -p0) < 0.0) rlSensorN = -rlSensorN;
        }
      }
    }
    vec3 rlViewN = mat3(modelViewMatrix) * rlSensorN;
    float rlViewLen = length(rlViewN);
    vec3 rlN = rlViewLen > 1e-6 ? rlViewN / rlViewLen : vec3(0.0, 0.0, 1.0);
    vec3 rlPos = mat3(modelViewMatrix) * p0 + modelViewMatrix[3].xyz;
    vec3 rlV = normalize(-rlPos);
    float rlCosEl = cos(relightElevation);
    vec3 rlDirL = normalize(vec3(
      rlCosEl * sin(relightAzimuth),
      sin(relightElevation),
      rlCosEl * cos(relightAzimuth)
    ));
    vec3 rlL = normalize(mix(rlDirL, rlV, relightFlashlight));
    float rlDist = max(0.25, length(rlPos));
    float rlCone = smoothstep(0.55, 0.96, max(0.0, rlV.z));
    float rlAtten = mix(1.0, rlCone * clamp(4.5 / (rlDist * rlDist), 0.15, 2.2), relightFlashlight);
    float rlDiff = max(dot(rlN, rlL), 0.0) * rlAtten;
    vec3 rlH = normalize(rlL + rlV);
    float rlSpec = pow(max(dot(rlN, rlH), 0.0), 32.0) * relightSpecular * 0.45 * rlAtten;
    vRelight = vec2(rlDiff, rlSpec);
  }
