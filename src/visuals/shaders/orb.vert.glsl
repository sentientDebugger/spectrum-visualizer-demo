// VERTEX SHADER: runs once per vertex, in parallel on the GPU (the orb has
// ~144k vertices, so ~144k copies of main() every frame). Its one required job
// is to write gl_Position: where this vertex lands on screen. Here it also
// moves the vertex first, which is how the sphere turns into a living blob
// without the CPU touching a single vertex.
//
// PulsingOrb.ts prepends noise.glsl to this file, so snoise() is defined.
// Three.js's ShaderMaterial also prepends the built-ins we use below:
// `position` and `normal` (per-vertex attributes from the geometry) and
// `modelViewMatrix`, `projectionMatrix`, `normalMatrix` (uniforms it sets).

// UNIFORMS: values set from TypeScript (PulsingOrb.update) once per frame.
// "Uniform" because every vertex in this draw call sees the same value. They
// are the bridge from the audio features on the CPU to the GPU.
uniform float uTime;         // seconds since start: drives the drift
uniform float uBass;         // 0..1
uniform float uTreble;       // 0..1
uniform float uBeat;         // beatPulse: 1 on a beat, decays toward 0
uniform float uNoiseScale;   // how many bumps fit across the orb (higher = smaller, busier bumps)
uniform float uAmount;       // extra bump depth at full bass (GUI "amount")
uniform float uRestAmount;   // bump depth in silence, so it always ripples
uniform float uSwell;        // 0..1, centred near 0.5: the overall spectrum level within its last half second (features.swell)
uniform float uSwellAmount;  // outward push of the whole orb at uSwell = 1
uniform float uKickAmount;   // extra outward push at beatPulse = 1
uniform float uTrebleAmount; // depth of the fine "fizz" layer at full treble
// The log bands (features.bands), one float each. MAX_BANDS comes from the
// material's `defines` (PulsingOrb.ts); only the first uBandCount are live.
uniform float uBands[MAX_BANDS];
uniform float uBandCount;
uniform float uSpectrumAmount; // outward push of a vertex whose band is at full level

// VARYINGS: per-vertex outputs the fragment shader reads. The GPU blends them
// across each triangle, so every pixel gets a smooth in-between value.
varying float vDisplacement; // how far this point was pushed out (+) or in (-), not counting the swell
varying vec3 vViewNormal;    // surface normal in view space (camera at origin)
varying vec3 vViewDir;       // from the surface toward the camera, view space

// A stable pseudo-random number in 0..1 for a point: the same point always
// gets the same number, but neighbouring points get unrelated ones. This is
// the classic sin-dot hash; it is fine here because positions are small
// (|p| ≈ 1), where sin keeps enough precision on every GPU.
float hash(vec3 p) {
  return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
}

// The level of the log band this vertex listens to, 0..1. Each vertex picks
// one band at random (by hashing its position), so every band gets about the
// same share of the surface. Because the bands are log-spaced, that is
// musically fair: the bass gets about a third of the vertices, not the ~1%
// it would get if vertices were spread evenly in Hz. Hashing the position
// (not the vertex index) keeps every copy of a shared corner in step.
float vertexBand(vec3 p) {
  int i = int(min(hash(p) * uBandCount, uBandCount - 1.0));
  return uBands[i];
}

void main() {
  // Drift: sliding the sample point through the noise field over time makes
  // the bumps flow across the surface. The fine layer drifts faster and in
  // another direction, so the two never move in lockstep.
  vec3 drift = vec3(0.0, uTime * 0.25, uTime * 0.12);
  vec3 fineDrift = vec3(uTime * 0.9, 0.0, -uTime * 0.6);

  // Big, slow bumps. Bass deepens them on top of a small resting depth.
  float big = snoise(position * uNoiseScale + drift);
  // Small, fast bumps (4x the frequency) that only appear with treble.
  float fine = snoise(position * uNoiseScale * 4.0 + fineDrift);

  // Spectrum texture: each vertex is pushed out by its own band, so the
  // surface bristles with whatever is playing (hats and vocals included), not
  // just the bass. Squaring the band level keeps quiet bands near zero, so
  // the orb isn't covered in constant fuzz: a typical band level of 0.5
  // becomes 0.25, while a loud band at 0.9 still reaches 0.81.
  float band = vertexBand(position);

  // Swell: the whole orb's size shows where the overall spectrum level sits
  // within its last half second. It grows toward full at a fresh high (a
  // snare, a vocal entry, a synth stab) and shrinks toward empty at a fresh
  // low, whatever the size of the step. Every vertex gets the same push, so
  // the shape doesn't change, only its size.
  float swell = uSwell * uSwellAmount;

  float displacement = big * (uRestAmount + uBass * uAmount)
                     + swell
                     + uBeat * uKickAmount // kick: a small jolt on each beat, an accent on top of the swell
                     + fine * uTreble * uTrebleAmount
                     + band * band * uSpectrumAmount;

  // Why along the normal: on a sphere the normal points straight out from the
  // centre, so a positive displacement raises a bump and a negative one digs
  // a dent. Moving vertices in any other direction would slide the surface
  // sideways and bunch triangles up instead of changing the shape.
  //
  // The icosahedron stores each shared corner once per triangle that uses it.
  // The displacement depends only on `position`, so all copies of a corner
  // move together and the surface never tears.
  vec3 displaced = position + normal * displacement;

  // Known simplification: `normal` is still the ORIGINAL sphere's normal. After
  // displacement the true surface tilts on every bump, but we don't recompute
  // normals (that needs the noise's slope at each vertex). This orb is unlit,
  // so only the fresnel rim uses the normal, and the sphere normal gives a
  // clean rim. Real lighting on the bumps would need it fixed.

  // Object space -> view space (relative to the camera) -> clip space (screen).
  vec4 viewPosition = modelViewMatrix * vec4(displaced, 1.0);
  gl_Position = projectionMatrix * viewPosition;

  // The swell is the same for every vertex, so it is left out of the colour.
  // That way the colour keeps meaning "bump vs dent" (see orb.frag.glsl),
  // instead of the whole orb flashing toward colour B on every swing.
  vDisplacement = displacement - swell;
  // normalMatrix rotates normals into view space the same way modelViewMatrix
  // rotates positions (it is built so non-uniform scaling can't skew them).
  vViewNormal = normalize(normalMatrix * normal);
  // In view space the camera sits at (0, 0, 0), so the direction from this
  // point to the camera is just minus its position.
  vViewDir = -viewPosition.xyz;
}
