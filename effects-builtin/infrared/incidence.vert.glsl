  if (infrared > 0.0) {
    vec3 irRay = normalize(-p0);
    float irCos = max(0.35, irRay.z);
    if (aSlot <= 0.5) {
      ivec2 irMaxPx = ivec2(resolution) - 1;
      float irMm0 = z * 1000.0;
      float irGap = max(edgeTol, 60.0);

      ivec2 irPxL = clamp(px + ivec2(-1, 0), ivec2(0), irMaxPx);
      ivec2 irPxR = clamp(px + ivec2(1, 0), ivec2(0), irMaxPx);
      ivec2 irPxU = clamp(px + ivec2(0, -1), ivec2(0), irMaxPx);
      ivec2 irPxD = clamp(px + ivec2(0, 1), ivec2(0), irMaxPx);

      float irL = depthAt(depthCurr, irPxL);
      float irR = depthAt(depthCurr, irPxR);
      float irU = depthAt(depthCurr, irPxU);
      float irD = depthAt(depthCurr, irPxD);

      bool irOkL = irPxL.x != px.x && irL > 0.0 && abs(irL - irMm0) < irGap;
      bool irOkR = irPxR.x != px.x && irR > 0.0 && abs(irR - irMm0) < irGap;
      bool irOkU = irPxU.y != px.y && irU > 0.0 && abs(irU - irMm0) < irGap;
      bool irOkD = irPxD.y != px.y && irD > 0.0 && abs(irD - irMm0) < irGap;

      vec3 irTx = vec3(0.0);
      bool irHasX = false;
      if (irOkL && irOkR) {
        irTx = unproject(vec2(irPxR), irR * 0.001) - unproject(vec2(irPxL), irL * 0.001);
        irHasX = true;
      } else if (irOkR) {
        irTx = unproject(vec2(irPxR), irR * 0.001) - p0;
        irHasX = true;
      } else if (irOkL) {
        irTx = p0 - unproject(vec2(irPxL), irL * 0.001);
        irHasX = true;
      }

      vec3 irTy = vec3(0.0);
      bool irHasY = false;
      if (irOkU && irOkD) {
        irTy = unproject(vec2(irPxD), irD * 0.001) - unproject(vec2(irPxU), irU * 0.001);
        irHasY = true;
      } else if (irOkD) {
        irTy = unproject(vec2(irPxD), irD * 0.001) - p0;
        irHasY = true;
      } else if (irOkU) {
        irTy = p0 - unproject(vec2(irPxU), irU * 0.001);
        irHasY = true;
      }

      if (irHasX && irHasY) {
        vec3 irRawN = cross(irTx, irTy);
        float irLenN = length(irRawN);
        if (irLenN > 1e-6) {
          vec3 irN = irRawN / irLenN;
          if (dot(irN, irRay) < 0.0) irN = -irN;
          irCos = clamp(dot(irN, irRay), 0.12, 1.0);
        }
      }
    }
    vIrIncidence = irCos;
  }
