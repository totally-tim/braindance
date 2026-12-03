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

      float rlL = depthAt(depthCurr, rlPxL);
      float rlR = depthAt(depthCurr, rlPxR);
      float rlU = depthAt(depthCurr, rlPxU);
      float rlD = depthAt(depthCurr, rlPxD);

      bool rlOkL = rlPxL.x != px.x && rlL > 0.0 && abs(rlL - rlMm0) < rlGap;
      bool rlOkR = rlPxR.x != px.x && rlR > 0.0 && abs(rlR - rlMm0) < rlGap;
      bool rlOkU = rlPxU.y != px.y && rlU > 0.0 && abs(rlU - rlMm0) < rlGap;
      bool rlOkD = rlPxD.y != px.y && rlD > 0.0 && abs(rlD - rlMm0) < rlGap;

      vec3 rlTx = vec3(0.0);
      bool rlHasX = false;
      if (rlOkL && rlOkR) {
        rlTx = unproject(vec2(rlPxR), rlR * 0.001) - unproject(vec2(rlPxL), rlL * 0.001);
        rlHasX = true;
      } else if (rlOkR) {
        rlTx = unproject(vec2(rlPxR), rlR * 0.001) - p0;
        rlHasX = true;
      } else if (rlOkL) {
        rlTx = p0 - unproject(vec2(rlPxL), rlL * 0.001);
        rlHasX = true;
      }

      vec3 rlTy = vec3(0.0);
      bool rlHasY = false;
      if (rlOkU && rlOkD) {
        rlTy = unproject(vec2(rlPxD), rlD * 0.001) - unproject(vec2(rlPxU), rlU * 0.001);
        rlHasY = true;
      } else if (rlOkD) {
        rlTy = unproject(vec2(rlPxD), rlD * 0.001) - p0;
        rlHasY = true;
      } else if (rlOkU) {
        rlTy = p0 - unproject(vec2(rlPxU), rlU * 0.001);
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
    vRelightNormal = rlViewLen > 1e-6 ? rlViewN / rlViewLen : vec3(0.0, 0.0, 1.0);
    vRelightPos = (modelViewMatrix * vec4(pos, 1.0)).xyz;
  }
