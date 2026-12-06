import { render } from 'preact';
import './styles.css';
import { App } from './App';
import { registerSW } from './core/pwa';

render(<App />, document.getElementById('app')!);
registerSW();
