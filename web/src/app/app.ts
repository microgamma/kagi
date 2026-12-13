import { Component, css, html, OnInit } from '@microphi/flux';
import { BehaviorSubject } from 'rxjs';
import { Kagi } from '../kagi';

@Component({
  selector: 'k-root',
  style: css`
    :host {
      display: block;
      font-family: ui-monospace, monospace;
      padding: 2rem;
    }
  `,
  template: html`<p>鍵 kagi {{ version$ }}</p>`,
})
export class App implements OnInit {
  readonly version$ = new BehaviorSubject('…');

  async fxOnInit(): Promise<void> {
    this.version$.next((await Kagi.load()).version);
  }
}
