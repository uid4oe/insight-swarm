import { NodeCircleProgram } from "sigma/rendering";

const DIAMOND_FRAGMENT_SHADER = /* glsl */ `
precision highp float;
varying vec4 v_color;
varying vec2 v_diffVector;
varying float v_radius;
uniform float u_correctionRatio;
const vec4 transparent = vec4(0.0, 0.0, 0.0, 0.0);
void main(void) {
  float border = u_correctionRatio * 2.8284;
  float manhattan = abs(v_diffVector.x) + abs(v_diffVector.y);
  float dist = manhattan - v_radius + border;
  #ifdef PICKING_MODE
  if (dist > border) gl_FragColor = transparent;
  else gl_FragColor = v_color;
  #else
  float t = 0.0;
  if (dist > border) t = 1.0;
  else if (dist > 0.0) t = dist / border;
  float normDist = v_radius > 0.0 ? manhattan / v_radius : 0.0;
  float luma = dot(v_color.rgb, vec3(0.299, 0.587, 0.114));
  float rimStrength = smoothstep(0.14, 0.30, luma) * v_color.a;
  float rim = smoothstep(0.84, 0.92, normDist) * rimStrength;
  float outerEdge = smoothstep(0.92, 0.99, normDist);
  vec3 rgb = mix(v_color.rgb, vec3(1.0, 0.98, 0.92), rim * 0.45);
  rgb = mix(rgb, vec3(0.035, 0.035, 0.063), outerEdge * rimStrength * 0.78);
  vec4 fillColor = vec4(rgb * v_color.a, v_color.a);
  gl_FragColor = mix(fillColor, transparent, t);
  #endif
}
`;

export class NodeDiamondProgram extends NodeCircleProgram {
	getDefinition() {
		const def = super.getDefinition();
		return { ...def, FRAGMENT_SHADER_SOURCE: DIAMOND_FRAGMENT_SHADER };
	}
}
