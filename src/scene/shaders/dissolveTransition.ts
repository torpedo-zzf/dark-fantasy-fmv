/**
 * Dark Fantasy FMV -> 3D Seamless Dissolve Transition Shaders
 * Dissolves the captured last frame of a pre-rendered video into the live 3D exploration stage
 * with organic FBM ash-erosion and smoldering amber/gold ember edges.
 */

export const dissolveVertexShader = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const dissolveFragmentShader = /* glsl */ `
  precision highp float;

  uniform sampler2D uTexture;
  uniform float uHasTexture;
  uniform float uProgress;
  uniform float uTime;
  uniform float uEdgeWidth;
  uniform vec3 uEdgeColorHot;
  uniform vec3 uEdgeColorCool;
  uniform vec2 uResolution;

  varying vec2 vUv;

  // 2D hash & value noise for organic parchment/ash burn pattern
  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);

    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));

    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float value = 0.0;
    float amp = 0.5;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 5; i++) {
      value += amp * noise(p);
      p = rot * p * 2.03 + vec2(17.1, 31.7);
      amp *= 0.5;
    }
    return value;
  }

  void main() {
    vec2 uv = vUv;
    float aspect = uResolution.x / max(uResolution.y, 1.0);
    vec2 noiseUv = vec2(uv.x * aspect, uv.y) * 3.4;

    // Combine radial lantern reveal from center with organic FBM noise
    float distFromCenter = length((uv - 0.5) * vec2(aspect, 1.0)) * 0.55;
    float n = fbm(noiseUv + vec2(0.0, uTime * 0.08));
    float dissolveField = mix(n, distFromCenter, 0.32);

    // Map uProgress [0..1] across full range including edge width
    float threshold = uProgress * (1.0 + uEdgeWidth * 2.2) - uEdgeWidth;
    float diff = dissolveField - threshold;

    // Discard fully dissolved pixels so live 3D canvas beneath is completely clear
    if (diff < 0.0) {
      discard;
    }

    // Sample captured last video frame or dark atmospheric fallback
    vec3 baseColor;
    if (uHasTexture > 0.5) {
      baseColor = texture2D(uTexture, uv).rgb;
    } else {
      float vig = smoothstep(1.15, 0.15, length(uv - 0.5) * 1.6);
      baseColor = mix(vec3(0.03, 0.032, 0.045), vec3(0.11, 0.095, 0.08), vig);
      baseColor += vec3(0.04, 0.03, 0.015) * n;
    }

    // Smoldering ember edge band
    float edgeMask = 1.0 - smoothstep(0.0, uEdgeWidth, diff);
    float innerHot = 1.0 - smoothstep(0.0, uEdgeWidth * 0.35, diff);
    vec3 emberColor = mix(uEdgeColorCool, uEdgeColorHot, innerHot);

    // Darken char right behind the ember band
    float charBand = (1.0 - smoothstep(uEdgeWidth, uEdgeWidth * 2.4, diff)) * (1.0 - edgeMask);
    vec3 finalColor = mix(baseColor, baseColor * 0.25, charBand * 0.75);
    finalColor = mix(finalColor, emberColor * 1.45, edgeMask);

    // Soft alpha feather at the very leading edge of the burn
    float alpha = smoothstep(0.0, uEdgeWidth * 0.22, diff);
    // Guarantee full fadeout near progress = 1
    alpha *= 1.0 - smoothstep(0.92, 1.0, uProgress);

    gl_FragColor = vec4(finalColor, alpha);
  }
`;
