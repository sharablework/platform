/**
 * The App Runtime (§7.7): renders any app from its resolved definitions with the Sharable UI kit, to the experience
 * standard (§7.9). It has no Mantine; the Studio mounts it for the preview and puts its design panel beside it.
 */

export type { NotificationItem, NotificationsAdapter } from './actions/Notifications.tsx';
export type {
	ShareAccessRequest,
	ShareAdapter,
	ShareContext,
	ShareManageAdapter,
	ShareOutcome,
	SharePerson,
	ShareRecordGrant,
	ShareRequest,
} from './actions/Share.tsx';
export { ComponentFrame } from './ComponentFrame.tsx';
export { DesignGear, DesignHandle } from './DesignHandle.tsx';
export {
	type AccessRequestAdapter,
	type AccessRequestContext,
	type AccessRequestLevel,
	type DesignTarget,
	makeEnv,
	type RuntimeEnv,
	RuntimeProvider,
	sameTarget,
	useOptionalRuntimeEnv,
	useRuntimeEnv,
} from './env.tsx';
export { FieldEditor, referenceLabels } from './fields/FieldEditor.tsx';
export { FieldValue, segmentColor } from './fields/FieldValue.tsx';
export { useRendered } from './fields/renderers.ts';
export { ListView } from './list/ListView.tsx';
export { Markdown } from './page/Markdown.tsx';
export { PageView } from './page/PageView.tsx';
export {
	actionDisabledReason,
	canDeleteComment,
	canEditRecord,
	canExportRecords,
	canPostComment,
	createFieldDisabledReason,
	effectiveBuilder,
	fieldReadOnlyReason,
	isViewOnlyRecordType,
} from './permissions.ts';
export { DetailView, RecordBody } from './record/Detail.tsx';
export { FormView } from './record/Form.tsx';
export { AppLoading, AppProblem, AppRuntimeView } from './shell/AppRuntimeView.tsx';
export { recordTitle, relativeTime } from './util.ts';
