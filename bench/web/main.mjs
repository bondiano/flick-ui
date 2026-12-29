import { app, plan } from './dist/Bench.js';
import { project } from './dist/Ui/Web.js';
import { validate } from './dist/Ui/Html.js';
import { mount } from '../../packages/ui-web/js/dom.mjs';

mount(document.getElementById('app'), app, { project, validate, plan });
