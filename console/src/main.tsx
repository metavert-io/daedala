import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/app.css';
import { App } from './App';
import { pair, takeSigninCode } from './lib/api';
import { setLinkError } from './views/SignIn';

const root = createRoot(document.getElementById('root')!);
const start = () => root.render(<StrictMode><App /></StrictMode>);
// a one-time sign-in link (`daedala console url`: #signin=<code>): the code leaves the address at once, then signs this
// browser in; a link that has expired or was used shows on the sign-in page
const code = takeSigninCode();
if (code) pair(code).catch(e => setLinkError(e)).finally(start);
else start();
// a link opened in a tab already on the console changes only the fragment: the page does not load again, so sign in here
// and start the app afresh
window.addEventListener('hashchange', () => {
  const c = takeSigninCode();
  if (c) pair(c).catch(e => setLinkError(e)).finally(() => location.reload());
});
