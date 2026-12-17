import { connectHost } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { mount } from './panel.js';

const host = connectHost();
let mounted = false;
host.onReady((context) => {
	applyHostReady(context, document.documentElement);
	if (mounted) return;
	mounted = true;
	mount(host, context);
});
