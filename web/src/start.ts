import { App as FluxApp, bootstrap, registerGlobalStyles } from '@microphi/flux';
import { App } from './app/app';
import { Rain } from './app/rain';
import { Wallet } from './app/wallet';
import styles from './styles.css?url';

registerGlobalStyles(styles);

@FluxApp({ declarations: [App, Rain, Wallet] })
class KagiApp {}

bootstrap(KagiApp);
