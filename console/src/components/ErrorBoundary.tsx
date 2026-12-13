// Any view that throws while it draws shows an error card, never a blank page: what happened in plain words, a way to try
// again, and the technical details behind a disclosure for a bug report.
import { Component, type ReactNode } from 'react';
import { Icon, copyText } from './ui';

type State = { error: Error | null; copied: boolean };
export class ErrorBoundary extends Component<{ children: ReactNode; what?: string }, State> {
  state: State = { error: null, copied: false };
  static getDerivedStateFromError(error: Error) { return { error, copied: false }; }
  render() {
    const e = this.state.error;
    if (!e) return this.props.children;
    const details = `${e.name}: ${e.message}\n${(e.stack ?? '').split('\n').slice(1, 8).join('\n')}`;
    return (
      <div className="content" role="alert">
        <div className="card card-pad" style={{ display: 'grid', gap: 12, maxWidth: 720 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><Icon name="circle-alert" className="bad ic-20" /><h2>{this.props.what ?? 'This view'} hit a problem</h2></div>
          <p>Something in the console went wrong while drawing it. Your project is untouched. Try again; if it keeps happening, copy the details into a bug report.</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn--primary" onClick={() => this.setState({ error: null })}><Icon name="refresh-cw" />Try again</button>
            <button type="button" className="btn btn--secondary" onClick={async () => this.setState({ copied: await copyText(details) })}><Icon name={this.state.copied ? 'check' : 'copy'} />{this.state.copied ? 'Copied' : 'Copy the details'}</button>
          </div>
          <details><summary className="hint" style={{ cursor: 'pointer', minHeight: 44, display: 'flex', alignItems: 'center' }}>Technical details</summary><pre className="pre wrap">{details}</pre></details>
        </div>
      </div>
    );
  }
}
