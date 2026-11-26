// FRAGMENT SHADER: runs once per pixel the orb covers (a "fragment" is a
// candidate pixel), after the vertex shader has placed the triangles. Its job
// is to write gl_FragColor: this pixel's color. It can't move anything; it
// only knows what the vertex shader handed it through the varyings.

uniform vec3 uColorA;  // valleys (dents), LINEAR color (Three.js converts hex -> linear)
uniform vec3 uColorB;  // peaks (bumps)
uniform float uMid;    // 0..1, brightens the rim
uniform float uLevel;  // 0..1, brightens the rim

// Same names and types as the vertex shader's varyings; the GPU links them by name.
varying float vDisplacement;
varying vec3 vViewNormal;
varying vec3 vViewDir;

void main() {
  // Color by height: dents lean to color A, bumps to color B. The window
  // (-0.1 .. 0.2) is in scene units; quiet ripples (about +/-0.05) only tint
  // the surface, while loud bass and beats push it out to full color B.
  // smoothstep eases the blend so the transition has no hard edge.
  float t = smoothstep(-0.1, 0.2, vDisplacement);
  vec3 color = mix(uColorA, uColorB, t);

  // Interpolation across a triangle shortens these vectors, so re-normalize.
  vec3 n = normalize(vViewNormal);
  vec3 v = normalize(vViewDir);

  // FRESNEL: surfaces facing you (normal along the view direction, dot ~ 1)
  // stay dark; surfaces seen edge-on (dot ~ 0) light up. That bright outline is
  // what makes glass, soap bubbles and atmospheres glow at their edges, and it
  // makes a flat-colored sphere read as round. The power sharpens the rim
  // into a thin band.
  float facing = clamp(dot(n, v), 0.0, 1.0);
  float fresnel = pow(1.0 - facing, 3.0);
  float rimStrength = 0.3 + 1.2 * uMid + 0.8 * uLevel;
  vec3 rimColor = mix(uColorB, vec3(1.0), 0.4); // a paler tint of the peak color
  // Equal HSL "lightness" is not equal brightness: the eye weighs green about
  // 10x more than blue (the luminance weights below), so a yellow rim is ~1.6x
  // brighter than the default pink one. Rescale the rim to a fixed luminance so
  // palette drift changes its hue but not how brightly it glows (bloom
  // thresholds on luminance, see PostFx).
  float rimLuminance = dot(rimColor, vec3(0.2126, 0.7152, 0.0722));
  rimColor *= 0.9 / max(rimLuminance, 0.05);
  color += rimColor * fresnel * rimStrength;

  gl_FragColor = vec4(color, 1.0);

  // Everything above is LINEAR light, and values may exceed 1 (a loud rim).
  // Built-in materials finish with these two steps automatically; a
  // ShaderMaterial must ask for them, or the orb won't match the ring:
  //  - tonemapping: applies the renderer's ACES curve, so >1 values roll off
  //    smoothly instead of clipping to flat white.
  //  - colorspace: converts linear -> sRGB, the encoding the screen expects.
  //    Skip it and every color comes out too dark and murky.
  // (While bloom is on, the scene renders into an off-screen target. Three.js
  // then turns both into no-ops, and PostFx's final OutputPass does this job
  // once for the whole image instead.)
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
