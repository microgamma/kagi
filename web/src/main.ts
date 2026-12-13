import 'reflect-metadata';
import { App as FluxApp, bootstrap } from '@microphi/flux';
import { App } from './app/app';

@FluxApp({ declarations: [App] })
class KagiApp {}

bootstrap(KagiApp);
