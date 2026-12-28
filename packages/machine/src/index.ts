/**
 * The 3D Inspect world (§7.11): an app's 3-floor architecture, live transaction replay and spatial inspector.
 */
export {
	type ArchDependencyDirection,
	type ArchDependencyEdge,
	type ArchDependencyGraph,
	type ArchDependencyHotspot,
	type ArchFloor,
	type ArchFloorId,
	type ArchModel,
	type ArchNode,
	type ArchNodeKind,
	type ArchPipe,
	blockFloor,
	buildArchitecture,
	dependenciesOfArch,
	FLOOR_META,
	isWriteTrail,
	neighboursOfArch,
	resolveArchNode,
	resolveHotspotTarget,
	type TransactionHop,
	transactionPath,
} from './architecture.ts';
export { InspectHud } from './InspectHud.tsx';
export {
	type ActiveScreenInfo,
	type InspectEditorOptions,
	type InspectJumpRequest,
	type InspectViewMode,
	InspectWorld,
	type LiveTrailPulse,
	type MachineApi,
	type ScreenHotspot,
} from './InspectWorld.tsx';
export { BLOCK_UNIT, chipColors, faceColors, KIND_WORDS, LAYER_HUE, SHAPES } from './kinds.ts';
export { type LayerExtra, STACK_OVER, sparkPath, tileFor, tilesOf } from './layout.ts';
