import type { ProgramInfo } from "sigma/rendering";
import { NodeCircleProgram } from "sigma/rendering";
import type { RenderParams } from "sigma/types";
import { applyGraphThemeUniforms } from "./graphTheme";

const BORDERED_CIRCLE_FRAGMENT_SHADER = /* glsl */ `
precision highp float;
varying vec4 v_color;
varying vec2 v_diffVector;
varying float v_radius;
uniform float u_correctionRatio;
uniform vec3 u_bgColor;
uniform float u_isLight;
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
  float chroma = max(v_color.r, max(v_color.g, v_color.b)) - min(v_color.r, min(v_color.g, v_color.b));
  float rimStrength = smoothstep(0.08, 0.20, chroma) * v_color.a;
  float rim = smoothstep(0.85, 0.93, normDist) * rimStrength;
  float outerEdge = smoothstep(0.93, 0.99, normDist);
  vec3 rimTarget = mix(vec3(1.0), v_color.rgb * 0.68, u_isLight);
  float rimAmount = mix(0.35, 0.42, u_isLight);
  vec3 rgb = mix(v_color.rgb, rimTarget, rim * rimAmount);
  float outerStrength = mix(0.78, 0.88 * rimStrength + 0.35 * (1.0 - rimStrength), u_isLight);
  rgb = mix(rgb, u_bgColor, outerEdge * outerStrength);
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

	setUniforms(params: RenderParams, programInfo: ProgramInfo): void {
		super.setUniforms(params, programInfo);
		applyGraphThemeUniforms(programInfo);
	}
}
