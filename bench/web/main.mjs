import { app, template } from './dist/Bench.js';
import { project_cached as project } from './dist/Ui/Web.js';
import { validate } from './dist/Ui/Html.js';
import { mount } from '../../packages/ui-web/js/dom.mjs';

mount(document.getElementById('app'), app, { project, validate, template });
