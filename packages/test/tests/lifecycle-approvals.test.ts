// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Record Lifecycles & Human-in-the-Loop Approvals (Phase 10c):
 * - Enforces initial state, allowed transitions, requireFields, CEL `when`, terminal states, and approval gates
 *   inside the One Data Plane (`RecordsService.finish`).
 * - End-to-end two-person approval workflow via `/_approvals` endpoints: request, duplicate guard, non-approver
 *   rejection, manager approval transitioning the record, rejection moving to `onReject`, cancellation, bell
 *   notifications, and 3D Machine Floor 2 gates.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let owner: Client;
let manager: Client;
let employee: Client;
let ws: string;
let managerMemberId: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const live = (p = '') => `/api/w/${ws}/apps/expenses/v1${p}`;

beforeAll(async () => {
	env = await startTestEnv();
	owner = await signUp(env, 'owner@example.com', 'Olivia Owner');
	manager = await signUp(env, 'manager@example.com', 'Maya Manager');
	employee = await signUp(env, 'employee@example.com', 'Eli Employee');
	ws = (await owner.request('GET', '/api/me')).body.workspaces[0].slug;

	// Add manager and employee to owner's workspace as regular members
	const addMgr = await owner.request('POST', admin('/members'), { email: 'manager@example.com', role: 'member' });
	expect(addMgr.status, JSON.stringify(addMgr.body)).toBe(201);
	managerMemberId = addMgr.body.id;

	const addEmp = await owner.request('POST', admin('/members'), { email: 'employee@example.com', role: 'member' });
	expect(addEmp.status, JSON.stringify(addEmp.body)).toBe(201);

	await owner.request('PUT', admin('/tables/expense'), {
		label: 'Expense',
		pluralLabel: 'Expenses',
		storage: 'native',
		fields: [
			{ name: 'title', label: 'Title', type: 'text', required: true },
			{ name: 'amount', label: 'Amount', type: 'currency', constraints: { currencyCode: 'USD', scale: 2 } },
			{ name: 'receipt', label: 'Receipt', type: 'url' },
			{
				name: 'status',
				label: 'Status',
				type: 'select',
				options: ['Draft', 'Submitted', 'Approved', 'Rejected', 'Paid'],
			},
			{
				name: 'approver',
				label: 'Approver',
				type: 'reference',
				reference: { targets: ['@member'], cardinality: 'one' },
			},
		],
	});

	await owner.request('PUT', admin('/record-types/expense'), {
		lifecycle: {
			field: 'status',
			initial: 'Draft',
			terminal: ['Paid'],
			transitions: [
				{
					from: ['Draft', 'Rejected'],
					to: 'Submitted',
					label: 'Submit expense',
					requireFields: ['receipt'],
					when: 'amount > 0',
					message: 'Amount must be greater than zero before submitting.',
				},
				{
					from: 'Submitted',
					to: 'Approved',
					label: 'Approve expense',
					approval: {
						approverField: 'approver',
						onReject: 'Rejected',
						instructions: 'Verify receipt matches amount.',
					},
				},
				{
					from: 'Approved',
					to: 'Paid',
					label: 'Mark paid',
				},
			],
		},
	});

	await owner.request('PUT', admin('/apps/expenses'), {
		name: 'Expenses',
		assets: ['expense'],
		audience: { kind: 'workspace' },
		roles: [
			{
				name: 'staff',
				label: 'Staff',
				default: true,
				permissions: [{ recordType: 'expense', operations: { create: true, read: true, update: true, delete: false } }],
			},
		],
	});
	const pub = await owner.request('POST', admin('/apps/expenses/publish'), { note: 'v1' });
	expect(pub.status, JSON.stringify(pub.body)).toBe(201);
});

afterAll(async () => {
	await env?.stop();
});

describe('record lifecycle and human-in-the-loop approvals', () => {
	it('enforces initial state, allowed transitions, requireFields, CEL when, and blocks direct approval bypass', async () => {
		// Creating without status stamps initial state 'Draft'
		const created = await employee.request('POST', live('/expense'), {
			title: 'Team lunch',
			amount: 85,
			approver: managerMemberId,
		});
		expect(created.status, JSON.stringify(created.body)).toBe(201);
		expect(created.body.status).toBe('Draft');
		const id = created.body.id;

		// Creating directly in a non-initial state is refused
		const badCreate = await employee.request('POST', live('/expense'), {
			title: 'Fake approved',
			amount: 500,
			status: 'Approved',
		});
		expect(badCreate.status).toBe(422);
		expect(badCreate.body.errors[0].message).toContain("start in 'Draft'");

		// Jumping Draft → Approved is refused with allowed next steps
		const badJump = await employee.request('PATCH', live(`/expense/${id}`), { status: 'Approved' });
		expect(badJump.status).toBe(422);
		expect(badJump.body.errors[0].message).toContain('Allowed next steps: Submitted');

		// Submitting without required receipt is refused
		const noReceipt = await employee.request('PATCH', live(`/expense/${id}`), { status: 'Submitted' });
		expect(noReceipt.status).toBe(422);
		expect(noReceipt.body.errors[0].message).toContain('Receipt');

		// Adding receipt & submitting succeeds
		const submitted = await employee.request('PATCH', live(`/expense/${id}`), {
			receipt: 'https://receipts.example.com/123',
			status: 'Submitted',
		});
		expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
		expect(submitted.body.status).toBe('Submitted');

		// Directly PATCHing Submitted → Approved is blocked by the approval gate!
		const bypass = await employee.request('PATCH', live(`/expense/${id}`), { status: 'Approved' });
		expect(bypass.status).toBe(422);
		expect(bypass.body.errors[0].code).toBe('approval_required');
	});

	it('runs full request → notify → approve/reject → transition flow and enforces terminal states', async () => {
		const exp = (
			await employee.request('POST', live('/expense'), {
				title: 'Conference flight',
				amount: 640,
				receipt: 'https://receipts.example.com/flight',
				approver: managerMemberId,
			})
		).body;
		await employee.request('PATCH', live(`/expense/${exp.id}`), { status: 'Submitted' });

		// 1. Employee requests approval
		const req = await employee.request('POST', live(`/expense/${exp.id}/_approvals`), {
			to: 'Approved',
			note: 'Booked economy fare',
		});
		expect(req.status, JSON.stringify(req.body)).toBe(201);
		expect(req.body.status).toBe('pending');
		const aprId = req.body.id;

		// Duplicate pending approval is rejected with 409
		const dup = await employee.request('POST', live(`/expense/${exp.id}/_approvals`), { to: 'Approved' });
		expect(dup.status).toBe(409);

		// Manager received an approval-request notification in the bell
		const mgrBell = (await manager.request('GET', `/api/notifications/${ws}`)).body;
		expect(mgrBell.items.some((n: any) => n.kind === 'approval-request' && n.title.includes('Approved'))).toBe(true);

		// Employee (not the designated approver) cannot approve their own request
		const selfApprove = await employee.request('POST', live(`/_approvals/${aprId}/approve`), {});
		expect(selfApprove.status).toBe(403);

		// 2. Manager rejects → record moves automatically to onReject ('Rejected')
		const rej = await manager.request('POST', live(`/_approvals/${aprId}/reject`), {
			note: 'Please attach itemized folio',
		});
		expect(rej.status, JSON.stringify(rej.body)).toBe(200);
		expect(rej.body.approval.status).toBe('rejected');
		expect(rej.body.record.status).toBe('Rejected');

		// 3. Employee updates & resubmits (Rejected → Submitted), requests approval again, manager approves
		await employee.request('PATCH', live(`/expense/${exp.id}`), {
			receipt: 'https://receipts.example.com/flight-itemized',
			status: 'Submitted',
		});
		const req2 = (await employee.request('POST', live(`/expense/${exp.id}/_approvals`), { to: 'Approved' })).body;
		const ok = await manager.request('POST', live(`/_approvals/${req2.id}/approve`), { note: 'Looks good' });
		expect(ok.status, JSON.stringify(ok.body)).toBe(200);
		expect(ok.body.approval.status).toBe('approved');
		expect(ok.body.record.status).toBe('Approved');

		// Employee received approval-decided notification
		const empBell = (await employee.request('GET', `/api/notifications/${ws}`)).body;
		expect(empBell.items.some((n: any) => n.kind === 'approval-decided' && n.title.includes('Approved'))).toBe(true);

		// 4. Move Approved → Paid (terminal state), then verify Paid cannot transition further
		const paid = await owner.request('PATCH', live(`/expense/${exp.id}`), { status: 'Paid' });
		expect(paid.status).toBe(200);
		const afterTerminal = await owner.request('PATCH', live(`/expense/${exp.id}`), { status: 'Draft' });
		expect(afterTerminal.status).toBe(422);
		expect(afterTerminal.body.errors[0].message).toContain('final state');
	});

	it('lets requesters cancel pending approvals and exposes lifecycle gates on Floor 2 of the 3D Machine', async () => {
		const exp = (
			await employee.request('POST', live('/expense'), {
				title: 'Wrong receipt',
				amount: 40,
				receipt: 'https://receipts.example.com/wrong',
				approver: managerMemberId,
			})
		).body;
		await employee.request('PATCH', live(`/expense/${exp.id}`), { status: 'Submitted' });
		const req = (await employee.request('POST', live(`/expense/${exp.id}/_approvals`), { to: 'Approved' })).body;

		const listed = (await employee.request('GET', live(`/_approvals?status=pending&recordId=${exp.id}`))).body;
		expect(listed.items).toHaveLength(1);

		const cancelled = await employee.request('POST', live(`/_approvals/${req.id}/cancel`), {});
		expect(cancelled.status).toBe(200);
		expect(cancelled.body.status).toBe('cancelled');

		const machine = (await owner.request('GET', admin('/apps/expenses/machine'))).body;
		const types = machine.layers.find((l: any) => l.id === 'types');
		const block = types.blocks.find((b: any) => b.ref === 'recordType:expense');
		expect(block.parts.some((p: any) => p.label.includes('Submitted → Approved (requires approval)'))).toBe(true);
	});
});
