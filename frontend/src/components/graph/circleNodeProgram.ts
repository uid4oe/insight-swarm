import { NodeCircleProgram } from "sigma/rendering";

const BORDERED_CIRCLE_FRAGMENT_SHADER = /* glsl */ `
precision highp float;
varying vec4 v_color;
varying vec2 v_diffVector;
varying float v_radius;
uniform float u_correctionRatio;
const vec4 transparent = vec4(0.0, 0.0, 0.0, 0.0);
void main(void) {
  float border = u_correctionRatio * 2.0;
  float len = length(v_diffVector);
  float dist = len - v_radius + border;
  #ifdef PICKING_MODE
  if (dist > border) gl_FragColor = transparent;
  else gl_FragColor = v_color;
  #else
  float t = 0.0;
  if (dist > border) t = 1.0;
  else if (dist > 0.0) t = dist / border;
  float normDist = v_radius > 0.0 ? len / v_radius : 0.0;
  float luma = dot(v_color.rgb, vec3(0.299, 0.587, 0.114));
  float rimStrength = smoothstep(0.14, 0.30, luma) * v_color.a;
  float rim = smoothstep(0.85, 0.93, normDist) * rimStrength;
  float outerEdge = smoothstep(0.93, 0.99, normDist);
  vec3 rgb = mix(v_color.rgb, vec3(1.0), rim * 0.35);
  rgb = mix(rgb, vec3(0.035, 0.035, 0.063), outerEdge * 0.78);
  vec4 fillColor = vec4(rgb * v_color.a, v_color.a);
  gl_FragColor = mix(fillColor, transparent, t);
  #endif
}
`;

export class NodeBorderedCircleProgram extends NodeCircleProgram {
	getDefinition() {
		const def = super.getDefinition();
		return { ...def, FRAGMENT_SHADER_SOURCE: BORDERED_CIRCLE_FRAGMENT_SHADER };
	}
}
