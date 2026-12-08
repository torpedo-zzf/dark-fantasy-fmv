/**
 * 3D 圣物检视器专用 GLSL 片段（纯字符串，无运行时 GPU 资源）。
 *
 * 1. RELIC_RIM_*  —— 通过 `onBeforeCompile` 注入 `MeshStandardMaterial`：
 *    冷金 / 苍蓝双色调菲涅尔边缘光 + 随时间缓慢呼吸的符文自发光脉冲。
 *    只向 `totalEmissiveRadiance` 追加光照，不改动 PBR 贴图、金属度与粗糙度链路。
 * 2. ASH_PARTICLE_* —— 缓慢上升飘散的灰烬 / 尘埃点精灵（THREE.Points）。
 * 3. AURA_PARTICLE_* —— 圣物挂点专属氛围微粒（提灯火星 / 盐雾 / 香炉青烟共用一套着色器）。
 */

/** 顶点着色器：声明世界坐标 varying，用于沿圣物高度方向扫过的符文光带。 */
export const RELIC_RIM_VERTEX_PARS = /* glsl */ `
varying vec3 vRelicWorldPos;
`;

/** 顶点着色器：紧跟 `#include <project_vertex>` 之后注入。 */
export const RELIC_RIM_VERTEX_MAIN = /* glsl */ `
{
	vec4 relicWorld = vec4( transformed, 1.0 );
	#ifdef USE_INSTANCING
		relicWorld = instanceMatrix * relicWorld;
	#endif
	vRelicWorldPos = ( modelMatrix * relicWorld ).xyz;
}
`;

/** 片元着色器：uniform 声明（值由 ItemInspector3D 共享，引用同一批 `{ value }` 对象）。 */
export const RELIC_RIM_FRAGMENT_PARS = /* glsl */ `
uniform float uRelicTime;
uniform vec3 uRimWarm;
uniform vec3 uRimCold;
uniform float uRimPower;
uniform float uRimStrength;
uniform vec3 uPulseColor;
uniform float uPulseStrength;
varying vec3 vRelicWorldPos;
`;

/** 片元着色器：紧跟 `#include <emissivemap_fragment>` 之后注入（此时 `normal` 已就绪）。 */
export const RELIC_RIM_FRAGMENT_MAIN = /* glsl */ `
{
	vec3 relicN = normalize( normal );
	vec3 relicV = normalize( vViewPosition );
	float relicNdV = clamp( dot( relicN, relicV ), 0.0, 1.0 );
	float relicFresnel = pow( 1.0 - relicNdV, uRimPower );

	// 暖色主光来自右上方，冷色补光来自左下方：按世界法线朝向在两种边缘光之间过渡
	vec3 relicWorldN = inverseTransformDirection( relicN, viewMatrix );
	float relicWarmSide = smoothstep( -0.4, 0.8, relicWorldN.y * 0.7 + relicWorldN.x * 0.45 );

	// 呼吸节律（约 7 秒一个周期）与沿高度缓慢上行的符文光带
	float relicBreath = 0.5 + 0.5 * sin( uRelicTime * 0.9 );
	float relicSweep = smoothstep( 0.35, 1.0, 0.5 + 0.5 * sin( vRelicWorldPos.y * 4.2 - uRelicTime * 0.55 ) );

	// 用固有色亮度与粗糙度调制边缘光强度，避免把暗部刻痕与粗糙表面洗成一片亮光
	float relicAlbedo = dot( diffuseColor.rgb, vec3( 0.299, 0.587, 0.114 ) );
	float relicDetail = ( 0.4 + 0.6 * smoothstep( 0.02, 0.5, relicAlbedo ) ) * mix( 1.0, 0.55, roughnessFactor );

	// 已有自发光贴图（符文）随呼吸明暗起伏
	totalEmissiveRadiance *= mix( 0.76, 1.2, relicBreath );
	// 微弱自发光脉冲：乘以固有色，保留贴图纹理层次
	totalEmissiveRadiance += diffuseColor.rgb * uPulseColor * ( uPulseStrength * relicBreath * ( 0.3 + 0.7 * relicSweep ) );
	// 菲涅尔边缘光
	totalEmissiveRadiance += mix( uRimCold, uRimWarm, relicWarmSide ) * ( relicFresnel * uRimStrength * relicDetail * ( 0.82 + 0.18 * relicBreath ) );
}
`;

/**
 * 灰烬 / 尘埃微粒顶点着色器。
 * `position.y` 为 [0, uHeight) 内的初始高度，着色器内按时间上移并循环回绕；
 * `aSeed` = (上升速度, 粒径, 相位, 亮度)。
 */
export const ASH_PARTICLE_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uScale;
uniform float uFloorY;
uniform float uHeight;
attribute vec4 aSeed;
varying float vAlpha;
varying float vEmber;

void main() {
	vec3 p = position;
	float travel = mod( p.y + uTime * aSeed.x, uHeight );
	p.y = uFloorY + travel;
	float life = travel / uHeight;

	float phase = aSeed.z * 6.2831853;
	p.x += sin( uTime * 0.31 + phase ) * 0.09 + sin( uTime * 0.83 + phase * 1.7 ) * 0.03;
	p.z += cos( uTime * 0.27 + phase * 1.3 ) * 0.09;

	vec4 mvPosition = modelViewMatrix * vec4( p, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	gl_PointSize = max( aSeed.y * uScale / max( -mvPosition.z, 0.1 ), 1.0 );

	// 贴近地面与升至顶部时淡入淡出，避免循环回绕时跳变
	vAlpha = smoothstep( 0.0, 0.12, life ) * ( 1.0 - smoothstep( 0.7, 1.0, life ) ) * aSeed.w;
	vEmber = step( 0.86, fract( aSeed.z * 7.13 ) );
}
`;

/** 灰烬 / 尘埃微粒片元着色器：柔边圆点，少数粒子带余烬暖色。 */
export const ASH_PARTICLE_FRAGMENT = /* glsl */ `
uniform vec3 uAshColor;
uniform vec3 uEmberColor;
varying float vAlpha;
varying float vEmber;

void main() {
	float dist = length( gl_PointCoord - 0.5 );
	float soft = smoothstep( 0.5, 0.05, dist );
	float alpha = soft * soft * vAlpha;
	if ( alpha < 0.003 ) discard;
	gl_FragColor = vec4( mix( uAshColor, uEmberColor, vEmber ), alpha );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

/**
 * 挂点氛围微粒顶点着色器（提灯火星 / 盐雾 / 香炉青烟共用，行为完全由 uniform 决定）。
 *
 * - `position.y` 为 [0,1) 内的初始生命相位，着色器内按 `uTime * aSeed.x` 推进并循环回绕；
 * - `aSeed` = (生命速度, 粒径, 相位, 亮度)；
 * - 粒子在挂点局部空间内沿 +Y 上升（uRise），同时绕竖轴盘旋（uSpin），
 *   半径随生命展开（uRadius → uRadius + uSpread），并叠加越往上越明显的细微湍流。
 */
export const AURA_PARTICLE_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uScale;
uniform float uRise;
uniform float uSpin;
uniform float uRadius;
uniform float uSpread;
uniform float uSize;
uniform float uSizeGrow;
uniform float uTwinkle;
attribute vec4 aSeed;
varying float vAlpha;
varying float vMix;

void main() {
	float life = fract( position.y + uTime * aSeed.x );
	float phase = aSeed.z * 6.2831853;
	float swirl = phase + uTime * uSpin * ( 0.55 + 0.9 * aSeed.w ) + life * uSpin * 2.2;
	float radius = uRadius * ( 0.3 + 0.7 * fract( aSeed.z * 13.7 ) )
		+ uSpread * life * ( 0.45 + 0.55 * fract( aSeed.w * 7.31 ) );

	vec3 p = vec3( cos( swirl ) * radius, life * uRise, sin( swirl ) * radius );
	float drift = 0.012 + 0.05 * life;
	p.x += sin( uTime * 0.9 + phase * 3.0 + life * 5.0 ) * drift;
	p.z += cos( uTime * 0.7 + phase * 2.0 + life * 4.0 ) * drift;

	vec4 mvPosition = modelViewMatrix * vec4( p, 1.0 );
	gl_Position = projectionMatrix * mvPosition;

	float size = uSize * ( 0.5 + aSeed.y ) * mix( 1.0, uSizeGrow, life );
	gl_PointSize = max( size * uScale / max( -mvPosition.z, 0.1 ), 1.0 );

	// 出生与消散两端淡入淡出，避免循环回绕时跳变
	float fade = smoothstep( 0.0, 0.14, life ) * ( 1.0 - smoothstep( 0.5, 1.0, life ) );
	float twinkle = mix( 1.0, 0.5 + 0.5 * sin( uTime * ( 5.0 + aSeed.y * 11.0 ) + phase * 5.0 ), uTwinkle );
	vAlpha = fade * ( 0.45 + 0.55 * aSeed.w ) * twinkle;
	vMix = fract( aSeed.z * 7.13 + aSeed.y * 3.71 );
}
`;

/**
 * 挂点氛围微粒片元着色器：柔边辉光 + 可选的高亮核心（uCore > 0 时火星带可泛光的 HDR 核心）。
 */
export const AURA_PARTICLE_FRAGMENT = /* glsl */ `
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform float uOpacity;
uniform float uCore;
varying float vAlpha;
varying float vMix;

void main() {
	float dist = length( gl_PointCoord - 0.5 );
	float glow = smoothstep( 0.5, 0.0, dist );
	float core = smoothstep( 0.2, 0.0, dist );
	float alpha = ( glow * glow + core * uCore ) * vAlpha * uOpacity;
	if ( alpha < 0.003 ) discard;
	gl_FragColor = vec4( mix( uColorA, uColorB, vMix ), alpha );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;
