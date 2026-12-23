import { readFileSync } from 'node:fs';

export const themeNames = JSON.parse(readFileSync(new URL('./themes.json', import.meta.url), 'utf8'));
const defaultPage = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

const escapeHtml = value => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const head = (title, css) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>
*{box-sizing:border-box}html,body{margin:0;min-height:100%;font-family:Arial,Helvetica,sans-serif}button,input{font:inherit}input{display:block;width:100%;background:#fff}button{cursor:pointer}
${css.trim()}
</style></head>`;

const page = (title, css, body) => `${head(title, css)}${body.trim()}`;

const errBox = (authError, message, cls = 'auth-error') => (
  authError ? `<div class="${cls}" role="alert">${message}</div>` : ''
);

const gitlabMark = `<svg width="84" height="84" viewBox="0 0 84 84" aria-hidden="true"><path fill="#e24329" d="M5 31 16 6l12 28H5Zm51 3L68 6l11 25-23 3Z"/><path fill="#fc6d26" d="m5 31 23 3 14 42L5 31Zm74 0-23 3-14 42 37-45Z"/><path fill="#fca326" d="M28 34h28L42 76 28 34Z"/><path fill="#e24329" d="m16 6 12 28h28L68 6 56 34H28L16 6Z"/></svg>`;
const githubMark = `<svg width="76" height="76" viewBox="0 0 80 80" aria-hidden="true"><circle cx="40" cy="40" r="37" fill="#141414"/><path fill="#fff" d="M19 23 28 27q12-7 24 0l9-4-1 15q6 15-12 20v8H32v-8Q14 53 20 38Z"/><path fill="#141414" d="M26 48q6 1 8 8h12q2-7 8-8-4 3-5 10H31q-1-7-5-10Z"/></svg>`;
const officeMark = `<svg width="128" height="110" viewBox="0 0 128 110" aria-hidden="true"><path fill="#fff" d="M12 16 71 4v101L12 94Z"/><path fill="#1474ba" d="M72 32h45v47H72z"/><path fill="none" stroke="#fff" stroke-width="4" d="M74 34 94 52l21-18"/><text x="27" y="67" font-size="32" fill="#0874bd" font-weight="bold">O</text></svg>`;

const themes = {
  default: ({ authError = false, branding = {}, intentCallback = true } = {}) => {
    let html = defaultPage;
    if (branding.companyName) {
      const safeCompany = escapeHtml(branding.companyName);
      html = html.replace('Operations portal</header>', `${safeCompany}</header>`);
    }
    if (!intentCallback) {
      html = html.replace(/\s*<form action="\/\.well-known\/intent"[\s\S]*?<\/form>/, '');
    }
    if (authError && intentCallback) {
      html = html.replace(
        '<form action="/.well-known/intent"',
        '<p role="alert" style="margin:1.25rem 0 0;padding:.65rem .85rem;background:#fdecea;border:1px solid #f5c2c0;border-radius:.35rem;color:#9b1c1c;font-size:.95rem">Unable to process request. Please provide a reason and try again.</p>\n    <form action="/.well-known/intent"'
      );
    }
    return html;
  },

  vsphere: ({ authError = false } = {}) => page(
    'VMware vSphere',
    `
body{color:#202020;background:#fff}
.shell{min-height:100vh;display:grid;grid-template-columns:49% 51%}
.left{padding:10vh 6vw 3rem}
.brand{font-size:clamp(24px,3vw,34px);font-weight:300;letter-spacing:-1px;margin:2.4rem 0 3.2rem}
.brand sup{font-size:12px}
.auth-error{background:#fbeaea;border-left:3px solid #c92100;color:#8c1d00;font-size:13px;padding:10px 12px;margin:0 0 16px}
.field{border:0;border-bottom:1px solid #bbb;padding:13px 3px;margin:12px 0 17px;outline:0}
.field::placeholder{color:#252525}
.remember{color:#aaa;font-size:14px;display:flex;align-items:center;gap:8px}
.remember input{width:auto}
.login{margin-top:5rem;background:#087bb7;border:0;color:white;width:100%;height:39px;letter-spacing:1px}
.right{background:#dcebed;position:relative;overflow:hidden}
.right:before{content:'';position:absolute;inset:-10%;background:linear-gradient(133deg,transparent 26%,#9dc8d9 26% 57%,transparent 57%),linear-gradient(45deg,#85cad8 26%,transparent 26% 54%,#8caeb2 54%),linear-gradient(133deg,transparent 56%,#4fa5c9 56% 77%,transparent 77%);opacity:.86}
.bar{position:fixed;bottom:0;left:0;right:0;background:#0e1012;color:#8f979e;padding:12px 4%;font-size:14px}
@media(max-width:700px){.shell{grid-template-columns:1fr}.right{display:none}.left{padding:8vh 8vw 6rem}}`,
    `<body><div class="shell"><main class="left"><div class="brand">VMware<sup>®</sup> vSphere</div><form method="post" action="/" autocomplete="off">${errBox(authError, 'Cannot complete login due to an incorrect user name or password.')}<input class="field" aria-label="Username" placeholder="domain\\username" autocomplete="off"><input class="field" aria-label="Password" type="password" placeholder="Password" autocomplete="off"><label class="remember"><input type="checkbox"> Use Windows session authentication</label><button class="login" type="submit">LOGIN</button></form></main><div class="right"></div></div><div class="bar">Download Enhanced Authentication Plugin</div></body></html>`
  ),

  owa: ({ authError = false } = {}) => page(
    'Exchange Admin Center',
    `
body{background:#f8f9fb;color:#444}
.shell{display:grid;grid-template-columns:25% 75%;min-height:100vh}
.rail{background:#0873bb;display:flex;justify-content:center;align-items:center}
.content{background:linear-gradient(#fbfbfd 72%,#f3f4f6 72%);padding:19vh 5vw 6vh 14vw}
.content h1{font-size:clamp(36px,4.2vw,58px);font-weight:300;margin:0 0 25px;white-space:nowrap}
.box{max-width:275px}
.auth-error{color:#a80000;font-size:12px;line-height:1.4;margin:0 0 12px}
.box label{display:block;color:#9da1a6;font-size:12px;margin:10px 0 5px}
.box input{height:31px;border:1px solid #b1b1b1;padding:5px}
.signin{border:0;background:transparent;color:#0873bb;font-size:22px;margin-top:35px;padding:0}
.signin span{display:inline-grid;place-items:center;border:2px solid #0873bb;border-radius:50%;width:23px;height:23px;font-size:18px;margin-right:8px}
.footer{position:absolute;right:8vw;bottom:5vh;color:#0873bb;font-size:20px}
@media(max-width:700px){.shell{grid-template-columns:72px 1fr}.rail svg{width:55px}.content{padding:14vh 7vw}.content h1{white-space:normal}}`,
    `<body><div class="shell"><aside class="rail">${officeMark}</aside><main class="content"><h1>Exchange Admin Center</h1><form class="box" method="post" action="/" autocomplete="off">${errBox(authError, "The user name or password you entered isn't correct. Try entering it again.")}<label for="owa-user">Domain\\user name</label><input id="owa-user" autocomplete="off" placeholder="domain\\username"><label for="owa-pass">Password</label><input id="owa-pass" type="password" autocomplete="off" placeholder="Password"><button type="submit" class="signin"><span>➜</span> sign in</button></form></main></div><div class="footer">▣ Office</div></body></html>`
  ),

  gitlab: ({ authError = false } = {}) => page(
    'GitLab Community Edition',
    `
body{background:#fff;color:#252525}
.wrap{max-width:520px;margin:10vh auto 2rem;padding:0 18px}
.logo{text-align:center}
.logo h1{font-size:25px;margin:13px 0 32px}
.auth-error{background:#dd2b0e;color:#fff;border-radius:4px;padding:12px 16px;margin:0 0 18px;font-size:14px}
.form label{display:block;font-weight:700;font-size:17px;margin:20px 0 8px}
.form input:not([type=checkbox]){height:42px;border:1px solid #8e9299;border-radius:5px;padding:10px}
.options{display:flex;justify-content:space-between;margin:20px 0 28px}
.options label{font-weight:400;margin:0;display:flex;align-items:center;gap:10px}
.options input{width:20px;height:20px}
.link{color:#2f73bd}
.sign{width:100%;background:#2f75c6;color:white;border:0;border-radius:5px;padding:11px;font-size:17px}
.fine{margin:22px 0;color:#333;line-height:1.55}
.register{text-align:center;margin-top:20px}
@media(max-width:550px){.wrap{margin:4vh auto}.options{gap:10px}}`,
    `<body><main class="wrap"><div class="logo">${gitlabMark}<h1>GitLab Community Edition</h1></div>${errBox(authError, 'Invalid login or password.')}<form class="form" method="post" action="/" autocomplete="off"><label for="gitlab-user">Username or email</label><input id="gitlab-user" autocomplete="off"><label for="gitlab-pass">Password</label><input id="gitlab-pass" type="password" autocomplete="off"><div class="options"><label><input type="checkbox"> Remember me</label><span class="link">Forgot your password?</span></div><button type="submit" class="sign">Sign in</button></form><p class="fine">By signing in you accept the <span class="link">Terms of Use</span> and acknowledge the <span class="link">Privacy Policy</span> and <span class="link">Cookie Policy</span>.</p><p class="register">Don't have an account yet? <span class="link">Register now</span></p></main></body></html>`
  ),

  'github-enterprise': ({ authError = false } = {}) => page(
    'GitHub Enterprise',
    `
body{color:#152442;background:#fff}
.close{position:absolute;top:24px;right:40px;color:#c5d1e4;font-size:42px}
.hero{text-align:center;margin:8vh auto 0;max-width:760px;padding:0 20px}
.hero h1{font-size:34px;font-weight:400;margin:17px 0 22px}
.hero p{line-height:1.6;font-size:18px}
.hero a{color:#367df1}
.tab{text-align:center;border-bottom:1px solid #dfe5ec;margin:45px 4% 28px;padding:18px}
.tab span{border-bottom:2px solid #3980f5;padding:18px 0 19px}
.form{max-width:380px;margin:auto}
.auth-error{background:#ffebe9;border:1px solid #ff818266;border-radius:6px;color:#cf222e;font-size:14px;padding:12px 14px;margin:16px 0 0}
.form label{display:block;font-size:17px;margin:28px 0 12px}
.form input{border:1px solid #cfd9e8;border-radius:8px;height:50px;padding:15px}
.form input::placeholder{color:#a7b6d0}
.sign{width:100%;height:52px;margin:32px 0;background:#3c80ef;color:white;border:0;border-radius:7px;font-size:18px}
@media(max-width:500px){.hero{margin-top:5vh}.hero h1{font-size:27px}.hero p{font-size:15px}.form{padding:0 20px}}`,
    `<body><div class="close" aria-hidden="true">×</div><header class="hero">${githubMark}<h1>GitHub Enterprise</h1><p>To create an integration with GitHub Enterprise, provide an authentication method. <a>Learn how to do this?</a></p></header><div class="tab"><span>Access Token</span></div><main><form class="form" method="post" action="/" autocomplete="off">${errBox(authError, 'Bad credentials. Verify your username, personal access token, and base URL.')}<label for="ghe-user">Username</label><input id="ghe-user" placeholder="Type here..." autocomplete="off"><label for="ghe-token">Personal Access Token</label><input id="ghe-token" type="password" placeholder="Type here..." autocomplete="off"><label for="ghe-url">Base URL</label><input id="ghe-url" placeholder="Type here..." autocomplete="off"><button type="submit" class="sign">Test connection</button></form></main></body></html>`
  ),

  adfs: ({ authError = false, branding = {} } = {}) => page(
    'Sign in',
    `
body{color:#202020;background:#fff}
.shell{display:grid;grid-template-columns:51% 49%;min-height:100vh}
.art{background:#3089d8;position:relative;overflow:hidden}
.art:before{content:'';position:absolute;inset:-15%;background:repeating-linear-gradient(145deg,transparent 0 150px,#75c8ee 151px,#75c8ee 152px,transparent 153px 290px),linear-gradient(20deg,transparent 20%,#2d7fd0 21% 56%,transparent 57%),linear-gradient(112deg,transparent 25%,#5ba1e1 26% 65%,transparent 66%);opacity:.75}
.art:after{content:'';position:absolute;left:-80px;bottom:-80px;width:340px;height:340px;border-radius:50%;border:28px double #75bde6;opacity:.6;box-shadow:0 0 0 25px #3289d6,0 0 0 40px #7cb4de}
.main{padding:7vh 8% 3rem}
.main h1{font-size:27px;font-weight:300;margin:0 0 60px}
.main p{font-size:14px;margin-bottom:27px}
.auth-error{color:#c85305;font-size:13px;line-height:1.4;max-width:350px;margin:0 0 12px}
.main input{max-width:350px;height:31px;border:1px solid #bbb;margin:8px 0;padding:5px}
.main button{background:#2875d9;color:#fff;border:0;padding:8px 22px;margin:33px 0 20px}
.main a{display:block;color:#2875d9;font-size:14px}
.copy{position:absolute;bottom:20px;color:#666;font-size:11px}
@media(max-width:700px){.shell{grid-template-columns:1fr}.art{display:none}.main{padding:8vh 8vw}.main h1{margin-bottom:45px}}`,
    `<body><div class="shell"><div class="art"></div><main class="main"><h1>${branding.companyName ? escapeHtml(branding.companyName) : 'Corporate Account'}</h1><p>Sign in with your organizational account</p><form method="post" action="/" autocomplete="off">${errBox(authError, 'Incorrect user ID or password. Type the correct user ID and password, and try again.')}<input placeholder="someone@example.com" autocomplete="off"><input type="password" placeholder="Password" autocomplete="off"><button type="submit">Sign in</button></form><a>Sign in with a certificate</a><div class="copy">${branding.footer ? escapeHtml(branding.footer) : '© Microsoft Corporation'}</div></main></div></body></html>`
  ),

  ilo6: ({ authError = false, branding = {} } = {}) => page(
    'HPE iLO 6',
    `
body{color:#343434}
.shell{min-height:100vh;display:grid;grid-template-columns:70.5% 29.5%}
.showcase{background:#565656;color:white;position:relative;display:grid;place-items:center;overflow:hidden}
.pattern{position:absolute;inset:0;opacity:.17}
.pattern svg{width:100%;height:100%}
.showcase main{position:relative;text-align:center}
.showcase h1{font-size:clamp(54px,6vw,78px);font-weight:600;margin:0 0 6rem}
.showcase .product{font-size:23px;margin:0 0 1.7rem}
.showcase small{display:block;line-height:1.8}
.panel{display:flex;flex-direction:column;justify-content:center;padding:35px 6%;position:relative}
.panel header{text-align:center;margin-bottom:28px}
.cube{width:74px;height:74px;margin:auto;color:#00a88d}
.cube svg{width:100%;height:100%}
.panel h2{font-size:42px;margin:9px 0 0;font-weight:600}
.auth-error{background:#fbeaea;border-left:4px solid #c9302c;color:#8a1f1d;font-size:13px;padding:12px 14px;margin:0 0 12px}
.panel input{height:61px;border:1px solid #d9d9d9;padding:0 24px;font-size:13px}
.panel input+input{border-top:0}
.panel button{width:100%;margin-top:12px;background:#00a88d;color:#fff;border:0;height:41px;font-weight:bold}
.notice{margin-top:22px;background:#d3d3d3;padding:25px 20px;font-size:15px}
.notice span{font-size:22px;margin-right:18px}
.legal{position:absolute;bottom:15px;left:0;right:0;text-align:center;font-size:10px;color:#666;line-height:2}
@media(max-width:760px){.shell{grid-template-columns:1fr}.showcase{min-height:28vh}.showcase h1{font-size:50px;margin:0}.showcase .product,.showcase small{display:none}.panel{min-height:72vh;padding:45px 8% 85px}}`,
    `<body><div class="shell"><div class="showcase"><div class="pattern"><svg aria-hidden="true"><defs><pattern id="cells" width="180" height="180" patternUnits="userSpaceOnUse"><path d="M90 13 151 48v71l-61 36-61-36V48Zm0 40 27 16v31l-27 16-27-16V69Zm0 0V28M63 69 37 53m80 16 26-16M90 116v32" fill="none" stroke="#222" stroke-width="6"/></pattern></defs><rect width="100%" height="100%" fill="url(#cells)"/></svg></div><main><h1>iLO 6</h1><p class="product">ProLiant</p><small>Firmware Version 1.05<br>${branding.hostname ? escapeHtml(branding.hostname) : 'iLO server'}</small></main></div><section class="panel"><header><div class="cube"><svg viewBox="0 0 80 80" aria-hidden="true"><path d="M40 3 72 22v37L40 77 8 59V22Zm0 19 15 9v18l-15 9-15-9V31Zm0 0V3M25 31 8 22m47 9 17-9M40 58v19" fill="none" stroke="currentColor" stroke-width="3"/></svg></div><h2>iLO 6</h2></header><form method="post" action="/" autocomplete="off">${errBox(authError, 'Invalid login attempt. Please check your username and password.')}<input aria-label="Local login name" placeholder="Local login name" autocomplete="off"><input aria-label="Password" type="password" placeholder="Password" autocomplete="off"><button type="submit">Log In</button></form><div class="notice"><span>ⓘ</span><strong>Logged Out:</strong> Session Expired.</div><footer class="legal">${branding.footer ? escapeHtml(branding.footer) : '© 2002-2022 Hewlett Packard Enterprise Development LP'}<br>Open source licenses</footer></section></div></body></html>`
  ),

  ilo2: ({ authError = false } = {}) => page(
    'Integrated Lights-Out 2',
    `
body{background:#e8e8e8;color:#222;font:11px Arial,sans-serif}
.hero{height:200px;display:grid;grid-template-columns:54% 46%}
.brand{background:#073461;color:white;display:flex;flex-direction:column;justify-content:end;padding:0 8px 13px}
.brand strong{font-size:31px;font-weight:300;letter-spacing:-1.6px}
.brand span{font-size:20px;color:#adc5d8}
.photo{background:linear-gradient(170deg,#e5f1f5 0 55%,#a8c5d0 56% 74%,#587d8d 75%);position:relative;overflow:hidden}
.photo:before{content:'';position:absolute;left:36%;top:32px;width:47%;height:30px;background:#16558a;border-radius:24px 13px 10px 8px;transform:rotate(8deg);box-shadow:0 5px 0 #06436d}
.photo:after{content:'';position:absolute;left:51%;top:52px;width:19%;height:135px;background:linear-gradient(90deg,#16477a,#2565a4,#0d477d);clip-path:polygon(25% 0,75% 0,80% 47%,100% 100%,0 100%,20% 47%)}
.fields{width:290px;margin:7px 8% 0 auto}
.auth-error{color:#b00020;font-weight:bold;font-size:11px;margin:0 0 8px 78px}
.row{display:grid;grid-template-columns:70px 1fr;align-items:center;margin-bottom:4px;text-align:right;gap:8px}
.row input{height:17px;border:1px solid #b5c3c8;font-size:11px}
.actions{padding-left:78px;margin-top:24px;display:flex;gap:4px}
.actions button{width:70px;height:17px;border:1px solid #8a9db0;background:linear-gradient(#9fb4ca,#5f83aa);color:white;font-size:10px;font-weight:bold}
.copy{width:260px;margin:62px 5% 0 auto;font-size:9px;line-height:1.15;font-weight:bold}
@media(max-width:600px){.hero{height:170px}.brand strong{font-size:22px}.brand span{font-size:15px}.fields{margin-right:auto}.copy{margin:60px auto}}`,
    `<body><header class="hero"><div class="brand"><strong>Integrated Lights-Out 2</strong><span>HP ProLiant</span></div><div class="photo" aria-hidden="true"></div></header><main><form class="fields" method="post" action="/" autocomplete="off">${errBox(authError, 'Login failed. Invalid login name or password.')}<div class="row"><label for="ilo2-user">Login name:</label><input id="ilo2-user" autocomplete="off"></div><div class="row"><label for="ilo2-pass">Password:</label><input id="ilo2-pass" type="password" autocomplete="off"></div><div class="actions"><button type="submit">Log In</button><button type="reset">Clear</button></div></form></main><footer class="copy">© Copyright 2007 Hewlett-Packard Development Company, L.P.<br><br>Contains security software licensed from RSA Data Security Inc.</footer></body></html>`
  ),

  idrac9: ({ authError = false } = {}) => page(
    'Login to iDRAC9',
    `
body{background:#087eb5;color:#fff;font:12px Arial,sans-serif}
.wrap{max-width:530px;margin:9vh auto 2rem;text-align:center;padding:0 18px}
.server{font-size:42px;line-height:1}
.wrap h1{font-size:21px;font-weight:300;margin:22px 0 3px}
.model{font-size:10px;margin-bottom:21px}
.rule{border-top:1px solid #3294bf;padding:15px 0;color:#aed5e8;font-size:10px}
.auth-error{background:#b91c1c;color:#fff;border-radius:2px;font-size:10px;padding:7px 10px;max-width:350px;margin:0 auto 14px;text-align:left}
.fields{display:grid;grid-template-columns:1fr 1fr;gap:20px;text-align:left;max-width:350px;margin:auto}
.fields label,.domain label{display:block;font-size:10px;margin:0 0 4px}
.fields input,.domain select{border:1px solid #ddd;height:25px;padding:3px 5px}
.domain{text-align:left;max-width:350px;margin:9px auto 16px}
.domain select{width:50%;background:#fff;font-size:10px}
.security{border-top:1px solid #3294bf;border-bottom:1px solid #3294bf;color:#b5d8e8;font-size:10px;padding:13px 0;text-align:left}
.login{margin:24px 0 12px;padding:5px 13px;border:1px solid #b3c2ca;background:#eee;color:#222;font-size:10px}
.dell{font-size:23px;font-weight:bold;letter-spacing:-1px}
.links{font-size:10px;color:#c6e5f1;margin-top:10px}
@media(max-width:550px){.wrap{margin-top:6vh}.fields{gap:10px}}`,
    `<body><main class="wrap"><div class="server" aria-hidden="true">▣</div><h1>Integrated Dell Remote Access Controller 9</h1><div class="model">PowerEdge R640&nbsp; | &nbsp;Enterprise</div><div class="rule">Type the User Name and Password and click Log In.</div><form method="post" action="/" autocomplete="off">${errBox(authError, 'RAC0212: Login failed. Verify that username and password is correct.')}<div class="fields"><div><label for="idrac9-user">Username:</label><input id="idrac9-user" autocomplete="off"></div><div><label for="idrac9-pass">Password:</label><input id="idrac9-pass" type="password" autocomplete="off"></div></div><div class="domain"><label for="idrac9-domain">Domain:</label><select id="idrac9-domain"><option>This iDRAC</option></select></div><div class="security">♢ Security Notice: By accessing this computer, you confirm that such access complies with your organization's security policy.</div><button class="login" type="submit">Log In</button></form><div class="dell">DELL EMC</div><div class="links">Help &nbsp;|&nbsp; Drivers &amp; Downloads &nbsp;|&nbsp; Manuals &nbsp;|&nbsp; About</div></main></body></html>`
  ),

  idrac8: ({ authError = false } = {}) => page(
    'Login to iDRAC8',
    `
body{background:repeating-linear-gradient(145deg,#f3f5f5 0 5px,#e6eaeb 6px 7px,#f3f5f5 8px 13px);color:#fff}
.card{width:min(840px,92vw);min-height:660px;margin:0 auto 30px;padding:30px 52px;background:linear-gradient(#3d4447,#171a1b 66%,#050606);border:8px solid white;box-shadow:0 0 4px #888;position:relative}
.brand{display:flex;align-items:center;gap:36px;border-bottom:1px solid #1d2224;padding-bottom:38px}
.dell{width:92px;height:92px;border:4px solid white;border-radius:50%;display:grid;place-items:center;font-size:26px;font-weight:bold;letter-spacing:-3px}
.brand h1{font-size:21px;line-height:1.15;font-weight:400;max-width:265px}
.brand span{margin-left:auto;font-size:19px}
.content h2{font-size:25px;margin:31px 0 25px}
.content p{font-size:16px;margin:0 0 13px}
.auth-error{background:#5b1f1f;border:1px solid #c94a4a;color:#ffd5d5;font-size:13px;padding:9px 12px;margin:16px 0 0;max-width:472px}
.fields{display:grid;grid-template-columns:220px 220px;gap:32px;margin-top:24px}
.fields label,.domain label{display:block;font-size:16px;font-weight:bold;margin-bottom:8px}
.fields input,.domain select{height:28px;border:2px solid #bbb;padding:2px 6px}
.domain{margin-top:20px;width:230px}
.domain select{width:100%;background:#fff}
.actions{position:absolute;bottom:40px;left:52px;right:52px;border-top:1px solid #555;padding-top:16px;display:flex;justify-content:end;gap:8px}
.actions button{min-width:94px;padding:6px;border:1px solid #69727a;border-radius:5px;background:linear-gradient(#e7e8e8,#888);color:#222}
.actions .submit{background:linear-gradient(#4599cc,#06528d);color:white}
.outside{text-align:center;color:#fff;text-shadow:0 1px 2px #555;font-size:13px}
@media(max-width:650px){.card{padding:24px;min-height:610px}.brand{gap:12px}.brand h1{font-size:16px}.brand span{display:none}.dell{width:65px;height:65px;font-size:18px}.fields{grid-template-columns:1fr;gap:14px}.actions{left:24px;right:24px}}`,
    `<body><main class="card"><header class="brand"><div class="dell">DELL</div><h1>Integrated Dell Remote<br>Access Controller 8</h1><span>Enterprise</span></header><form method="post" action="/" autocomplete="off"><section class="content"><h2>Login</h2><p>PowerEdge T630</p><p><strong>Type the Username and Password and click Submit.</strong></p>${errBox(authError, 'RAC0212: Login failed. Verify that username and password is correct.')}<div class="fields"><div><label for="idrac8-user">Username:</label><input id="idrac8-user" autocomplete="off"></div><div><label for="idrac8-pass">Password:</label><input id="idrac8-pass" type="password" autocomplete="off"></div></div><div class="domain"><label for="idrac8-domain">Domain:</label><select id="idrac8-domain"><option>This iDRAC</option></select></div></section><div class="actions"><button type="button">Cancel</button><button type="submit" class="submit">Submit</button></div></form></main><footer class="outside">Support &nbsp; | &nbsp; About</footer></body></html>`
  ),

  citrix: ({ authError = false } = {}) => page(
    'Citrix Gateway',
    `
body{background:linear-gradient(145deg,#334b55 0%,#332e46 55%,#54314b 78%,#392d42);color:white;min-height:100vh;overflow-x:hidden}
.background{position:absolute;inset:0;background:linear-gradient(115deg,transparent 16%,#53616a55 16% 36%,transparent 36% 75%,#211d3655 75%),linear-gradient(25deg,#bf724355,transparent 20% 77%,#682d6555);pointer-events:none}
.band{position:relative;display:grid;grid-template-columns:28% 72%;align-items:center;min-height:355px;background:#3a3440cb;margin-top:22vh;padding:0 8.5%}
.brand{font-size:23px;white-space:nowrap}
.brand strong{font-weight:bold}
.brand span{font-weight:300}
.login{max-width:570px}
.login h1{font-size:17px;font-weight:400;margin:0 0 20px}
.auth-error{background:#c0392b33;border:1px solid #e74c3c;color:#ffd2cc;font-size:14px;padding:8px 12px;margin:0 0 14px}
.row{display:grid;grid-template-columns:160px 1fr;align-items:center;gap:22px;margin:6px 0}
.row label{color:#aaa;font-size:17px}
.row input{height:45px;border:0;border-radius:2px;padding:10px}
.login button{display:block;margin:27px 0 0 182px;width:calc(100% - 182px);height:45px;border:0;background:#05a4bf;color:#fff;font-weight:bold}
@media(max-width:780px){.band{grid-template-columns:1fr;gap:20px;padding:35px 7%;margin-top:12vh}.row{grid-template-columns:110px 1fr;gap:10px}.login button{margin-left:120px;width:calc(100% - 120px)}}`,
    `<body><div class="background"></div><main class="band"><div class="brand"><strong>Citrix</strong> <span>Gateway</span></div><section class="login"><h1>Please log on</h1><form method="post" action="/" autocomplete="off">${errBox(authError, 'Incorrect user name or password')}<div class="row"><label for="citrix-user">User name</label><input id="citrix-user" autocomplete="off"></div><div class="row"><label for="citrix-pass">Password :</label><input id="citrix-pass" type="password" autocomplete="off"></div><button type="submit">Log On</button></form></section></main></body></html>`
  ),

  fortinet: ({ authError = false } = {}) => page(
    'Fortinet Login',
    `
body{background:#fff;color:#555;min-height:100vh;display:grid;place-items:center}
.card{width:352px;border:1px solid #bbb;background:#fafafa}
.top{height:41px;background:#4b955b;display:flex;align-items:center;padding:9px}
.mark{width:27px;height:24px;display:grid;grid-template-columns:repeat(3,6px);grid-template-rows:repeat(3,6px);gap:2px}
.mark i{background:white;border-radius:1px}
.mark i:nth-child(5){visibility:hidden}
.inner{padding:24px 33px 21px}
.auth-error{color:#c62828;font-size:12px;margin:0 0 10px;text-align:center}
.inner input{height:27px;border:1px solid #ccc;padding:4px 8px;margin-bottom:7px;box-shadow:0 1px 2px #ddd}
.inner button{width:100%;height:28px;background:#4b955b;color:#fff;border:0;margin-top:19px;font-size:14px}
@media(max-width:400px){.card{width:90vw}}`,
    `<body><main class="card"><div class="top"><span class="mark" aria-label="Fortinet"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span></div><form class="inner" method="post" action="/" autocomplete="off">${errBox(authError, 'Authentication failure')}<input aria-label="Username" placeholder="Username" autocomplete="off"><input aria-label="Password" type="password" placeholder="Password" autocomplete="off"><button type="submit">Login</button></form></main></body></html>`
  ),

  f5: ({ authError = false, branding = {} } = {}) => page(
    'BIG-IP Configuration Utility',
    `
body{background:#c9c7c5;color:#333;font:17px Arial,sans-serif}
.frame{margin:8px;border:2px solid #aaa;background:#eee;min-height:calc(100vh - 60px);padding:10px}
.banner{height:150px;background:repeating-linear-gradient(130deg,#717f91 0 3px,#758397 4px 6px);display:flex;align-items:center;color:#e5e9ef}
.logo{width:100px;height:100px;border-radius:50%;margin:0 24%;background:radial-gradient(circle at 35% 20%,#fa8791,#ce1829 65%,#73101d);box-shadow:0 5px 6px #444;display:grid;place-items:center;color:white;font-size:56px;font-style:italic;font-weight:bold}
.banner h1{font-size:29px;font-weight:300;line-height:1.2}
.content{display:grid;grid-template-columns:31% 69%;gap:8px;margin-top:10px;min-height:calc(100vh - 230px)}
.sidebar{padding:10px 28px}
.sidebar h2{font-size:19px;margin:16px 0 7px;border-bottom:2px dotted #ccc}
.sidebar p{color:#74839a;margin:5px 0 25px}
.auth-error{background:#fdecea;border:1px solid #f5c2c0;color:#b00020;font-size:14px;padding:8px 10px;margin:14px 0}
.sidebar input{height:45px;border:2px solid #bbb;background:#fffbdc;padding:8px}
.sidebar button{margin-top:20px;padding:4px 14px;border:1px solid #aaa;background:linear-gradient(#fff,#ddd);font-size:20px}
.welcome{background:white;border:2px solid #bbb;padding:35px 40px;font-size:22px;color:#505d74}
.welcome p{margin:8px 0 24px}
.copy{text-align:center;color:#555;font-size:14px;padding:10px}
@media(max-width:760px){.logo{margin:0 20px;width:65px;height:65px;font-size:38px}.banner h1{font-size:20px}.content{grid-template-columns:1fr}.sidebar{padding:10px}.welcome{min-height:180px;padding:25px}}`,
    `<body><div class="frame"><header class="banner"><div class="logo">f5</div><h1>BIG-IP Configuration Utility<br>F5 Networks, Inc.</h1></header><main class="content"><section class="sidebar"><h2>Hostname</h2><p>${branding.hostname ? escapeHtml(branding.hostname) : 'bigip-01.internal'}</p><h2>IP Address</h2><p>${branding.ipLabel ? escapeHtml(branding.ipLabel) : '10.24.0.10'}</p><form method="post" action="/" autocomplete="off">${errBox(authError, 'Login failed. Please verify your username and password.')}<h2><label for="f5-user">Username</label></h2><input id="f5-user" autocomplete="off"><h2><label for="f5-pass">Password</label></h2><input id="f5-pass" type="password" autocomplete="off"><button type="submit">Log in</button></form></section><section class="welcome"><p>Welcome to the BIG-IP Configuration Utility.</p><p>Log in with your username and password using the fields on the left.</p></section></main></div><footer class="copy">${branding.footer ? escapeHtml(branding.footer) : '© F5 Networks, Inc. All rights reserved.'}</footer></body></html>`
  ),
};

for (const name of themeNames) {
  if (!Object.hasOwn(themes, name)) throw new Error(`Missing theme renderer: ${name}`);
}

export function renderTheme(name = 'default', options = {}) {
  if (!Object.hasOwn(themes, name)) throw new Error(`Unknown theme: ${name}`);
  const html = themes[name](options);
  if (options.branding?.title) {
    return html.replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(options.branding.title)}</title>`);
  }
  return html;
}
