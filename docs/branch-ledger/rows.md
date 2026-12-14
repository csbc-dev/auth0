# 分岐台帳の全行

[結果と対応](README.md)の元になった台帳です。対象は v0.6.0(6f34d98)で、今の動きではありません。

- 180 行は、仕様 4 文書だけを読んで書き、照合の前に固定した。実装やほかの文書を読んで気付いたことは、この表に足していない。
- 場所: RL = README-LOCAL、RR = README-REMOTE、SPEC = SPEC-REMOTE。
- 固定時: 「黙」は文書に答えがない行、「根拠」は答えがある行。
- 判定: 「食い違い」「文書内の食い違い」「未決」が当たり。「実装だけ」は、文書にはないが実装が意図して決めている行。
- 確かめ方: 動かした 107 行、読んだだけ 51 行、見ていない 22 行。

| ID | 出どころ | 場所 | 崩れる条件 | 固定時 | 判定 | 重さ | 確かめ方 | 対応 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| F01 | 自由 | RL§RedirectCallback | URL に code と state があるが Auth0 のものではない(別の OAuth)ときどうなる | 黙 | 未決 | 低 | 動かした | コードを修正 |
| F02 | 自由 | RL§RedirectCallback | callback が error/error_description で戻ったとき error プロパティはどうなる | 根拠(残すだけ。error には出ない) | 文書どおり | - | 動かした | - |
| F03 | 自由 | RL§RedirectCallback | handleRedirectCallback が失敗したとき code/state は URL に残るか(再読み込みで繰り返すか) | 黙 | 未決 | 低 | 動かした | コードを修正 |
| F04 | 自由 | RL§RedirectCallback | login({appState}) で渡した appState は callback 後どこで受け取れるか | 黙 | 食い違い | 中 | 動かした | コードを修正 |
| F05 | 自由 | RL§RedirectCallback | replaceState で router の history.state は残るか | 黙 | 実装だけ | - | 読んだ | - |
| F06 | 自由 | RL§RedirectCallback | code/state 以外の query と hash は残るか | 根拠(code と state だけ消す) | 文書どおり | - | 読んだ | - |
| F07 | 自由 | RL QuickStart4 | README の Bearer の例は、redirect から戻った初回のログインで fetch するか(listener 登録が init 完了後) | 根拠(Re-run on every login / logout transition) | 食い違い | 中 | 動かした | 文書を修正 |
| F08 | 自由 | RL QuickStart4 × Error contract | getToken() が失敗して null のとき、例は何を送るか | 黙 | 未決 | 低 | 読んだ | 文書を修正 |
| F09 | 自由 | RL QuickStart1 | redirect-uri="/callback" の相対パスは Auth0 に何として送られるか | 黙 | 食い違い | 中 | 動かした | 文書を修正 |
| F10 | 自由 | RL 既定値 | 既定(memory + refresh tokens)でページを再読み込みしたとき、ログイン状態は残るか | 黙 | 未決 | 中 | 動かした | 文書を修正 |
| F11 | 自由 | RL State | ログイン後に refresh token が失効し getToken() が失敗したとき authenticated/user はどうなる | 黙 | 実装だけ | - | 動かした | - |
| F12 | 自由 | RL State | error はいつ null に戻るか | 黙 | 実装だけ | - | 読んだ | - |
| F13 | 自由 | RL login | 認証済みのときに login() を呼ぶとどうなる | 黙 | 実装だけ | - | 読んだ | - |
| F14 | 自由 | RL login | login() の実行中にもう一度 login() / trigger=true / クリックが来たら | 黙 | 実装だけ | - | 読んだ | - |
| F15 | 自由 | RL logout | 未ログインで logout() を呼ぶと | 黙 | 見ていない | - | 見ていない | - |
| F16 | 自由 | RL logout | SDK の logout が失敗したとき authenticated/user/connected はどうなる | 黙(error が立つことだけ書いてある) | 実装だけ | - | 動かした | - |
| F17 | 自由 | RL Design Notes × RR Quick Start | domain / client-id が connect 後に届いたとき初期化されるか(auth0-config の例はこれを前提) | 根拠(RL: 再初期化しない。RR: bind で後から届く) | ほかの文書だけ | - | 読んだ | - |
| F18 | 自由 | RL Design Notes | 初期化済みの後で domain / client-id を変えたら | 根拠(再初期化しない) | 文書どおり | - | 読んだ | - |
| F19 | 自由 | RL | 初期化が失敗したあと、やり直す手段はあるか | 黙 | 実装だけ | - | 動かした | - |
| F20 | 自由 | RL | gate を DOM から外して付け直したとき、再初期化するか | 黙(once on connectedCallback) | 実装だけ | - | 動かした | - |
| F21 | 自由 | RL | gate が init 中に DOM から外れたら | 黙 | 実装だけ | - | 読んだ | - |
| F22 | 自由 | RL | 1 ページに gate が 2 つあるとき(RR が複数 Core 用に勧める形)、redirect callback はどちらが処理するか | 黙 | 未決 | 中 | 動かした | 文書を修正 |
| F23 | 自由 | RL DOM Trigger | data-authtarget の id が gate でないとき | 根拠(黙って無視) | 文書どおり | - | 読んだ | - |
| F24 | 自由 | RL DOM Trigger | popup + data-authtarget で、初期化が終わる前にクリックしたら popup は開けるか | 黙 | 見ていない | - | 見ていない | - |
| F25 | 自由 | RL auth0-logout | target の id が見つからないとき | 根拠(無視 + console.warn、fallback しない) | 文書どおり | - | 読んだ | - |
| F26 | 自由 | RL auth0-logout | return-to を省いたとき | 黙 | 見ていない | - | 見ていない | - |
| F27 | 自由 | RL auth0-logout | キーボードで操作できるか | 黙 | 未決 | 低 | 動かした | 残した |
| F28 | 自由 | RL Error contract | getToken() を initialize 前に呼ぶと | 根拠(同期 throw)と Design Notes(初期化を待つ。safe to call immediately) | 文書内の食い違い | 低 | 動かした | 文書を修正 |
| F29 | 自由 | RL/RR/SPEC | connect() の前提違反(audience なし・URL なし)は同期 throw か reject か | 根拠(RL: synchronous throw、SPEC: throw synchronously、RR: reject) | 食い違い | 低 | 動かした | 文書を修正 |
| F30 | 自由 | RR State | mode=local のまま connect(url) を呼ぶと | 黙 | 実装だけ | - | 読んだ | - |
| F31 | 自由 | RR | 未ログインで connect() を呼ぶと | 根拠(missing token で reject) | 文書どおり | - | 動かした | - |
| F32 | 自由 | RR | 接続中に別ユーザーでログインし直したら、既存の WebSocket と Core はどちらのユーザーか | 黙 | 未決 | 高 | 動かした | コードを修正 |
| F33 | 自由 | RR/SPEC§3.7 | ready のあとに transport が切れたとき、session の ready / connecting / error は何になる | 黙(session が終わることだけ) | 未決 | 中 | 動かした | コードを修正 |
| F34 | 自由 | RR/SPEC§3.4.1 | session 使用時に回線が切れたら、誰がどう再接続するか(scheduler は session 終了で dispose せよ、reconnect は呼び手の接続になる) | 黙 | 未決 | 中 | 動かした | 文書を修正 |
| F35 | 自由 | RR/SPEC | サーバーが 1008/4401/4403 で閉じたとき、アプリは close code を知れるか | 黙(RR は 4401/4403 で分岐せよと書く) | 食い違い | 中 | 読んだ | コードを修正 |
| F36 | 自由 | SPEC§3.4.1 | _defaultIsAuthError は、refreshToken/reconnect が実際に reject する値で login_required を見分けられるか | 根拠(login_required は即 logout) | 食い違い | 中 | 動かした | コードを修正 |
| F37 | 自由 | SPEC§3.4.1 | _defaultIsAuthError は、サーバーの拒否(sub 不一致、token 不正)を見分けられるか | 根拠(4401/4403 は即 logout) | 食い違い | 中 | 動かした | コードを修正 |
| F38 | 自由 | SPEC§3.3 × §3.7 | connect() で token 取得に失敗したとき、既存の接続は閉じられるか残るか | 根拠(§3.3: 取得後に閉じる / §3.7: 冒頭で必ず閉じる) | 文書内の食い違い | 低 | 動かした | 文書を修正 |
| F39 | 自由 | SPEC§3.3 × §4.4 | token が不正なとき connect() は reject するか(サーバーは open 後に close 1008) | 根拠(SPEC: Server accepted the token at handshake) | 文書内の食い違い | 低 | 動かした | 文書を修正 |
| F40 | 自由 | SPEC§4.1 | allowedOrigins を省いたとき | 黙(§9.1 は Origin check を Required とする) | 文書内の食い違い | 低 | 動かした | 文書を修正 |
| F41 | 自由 | SPEC§4.1 | allowedOrigins があり Origin ヘッダがない接続 | 黙 | 実装だけ | - | 動かした | - |
| F42 | 自由 | SPEC§4.1 | createCores が例外を投げたら | 黙 | 未決 | 中 | 動かした | コードを修正 |
| F43 | 自由 | SPEC§4.1 | createCores が Promise を返したら(async factory) | 黙 | 未決 | 中 | 動かした | コードを修正 |
| F44 | 自由 | SPEC§4.2 | token に sub がないとき | 黙 | 実装だけ | - | 動かした | - |
| F45 | 自由 | SPEC§4.2 | token の署名 alg が RS256 以外のとき | 根拠(RS256 を検証) | 文書どおり | - | 読んだ | - |
| F46 | 自由 | SPEC§3.4.1 | refresh で sub が違うとき | 根拠(4403 Token subject mismatch) | 文書どおり | - | 動かした | - |
| F47 | 自由 | SPEC§3.4.1 × §15.1 | refresh で sub は同じで org_id が違うとき | 黙 | 未決 | 中 | 動かした | コードを修正 |
| F48 | 自由 | SPEC§3.4.1 | refresh の args が配列でない / token が文字列でないとき | 黙 | 実装だけ | - | 動かした | - |
| F49 | 自由 | SPEC§3.4.1 × §4.1 × §6.2 | onTokenRefresh と期限延長はどちらが先か | 根拠(§3.4.1: 延長が先 / §4.1, §6.2: hook が先) | 文書内の食い違い | 低 | 読んだ | 文書を修正 |
| F50 | 自由 | SPEC§5.3.1 | requiresPermission を宣言し、createAuthenticatedWSS だけで動かしたとき、権限のないユーザーの呼び出しは止まるか | 根拠(impossible to forget / never reaches the Core) | 食い違い | 高 | 動かした | コードを修正 |
| F51 | 自由 | SPEC§5.3.1 | refresh で permissions が減ったとき、middleware はどの permissions を見るか | 根拠(session's UserContext)だがコード例は接続時の user を閉じ込める | 文書内の食い違い | 低 | 読んだ | コードを修正 |
| F52 | 自由 | SPEC§5.1 | updateUser: 重複を含む配列で権限が減ったとき changed が出るか | 黙 | 食い違い | 低 | 動かした | 文書を修正 |
| F53 | 自由 | SPEC§5.1 | updateUser: orgId や raw だけが変わったとき | 根拠(deltas のみ)。orgId は公開していない | 文書どおり | - | 読んだ | - |
| F54 | 自由 | SPEC§6.3 | 接続が切れたとき Core の後始末(timer, 購読)は誰がするか | 黙(GC eligible) | 未決 | 中 | 動かした | コードを修正 |
| F55 | 自由 | RR | session の target に複数の session があるとき | 根拠(2 つ目は guard で error) | 文書どおり | - | 動かした | - |
| F56 | 自由 | RR | payload child が session 開始後に追加・差し替え・削除されたら | 黙 | 未決 | 低 | 動かした | 残した |
| F57 | 自由 | RR | gate を DOM から外して付け直したとき、session は再接続するか | 黙 | 未決 | 中 | 動かした | コードを修正 |
| F58 | 自由 | RR | auto-connect=false で start() をログイン前に呼ぶと | 黙 | 見ていない | - | 見ていない | - |
| F59 | 自由 | RR | start() を続けて 2 回呼ぶと | 根拠(restart) | 文書どおり | - | 読んだ | - |
| F60 | 自由 | RR TypeScript | RR の import type 一覧は本当にルートから取れるか | 根拠 | 文書どおり | - | 読んだ | - |
| F61 | 自由 | SPEC§15.5 | 管理者がセッションを失効させたいとき、サーバー側で該当接続を閉じる手段はあるか | 黙(4401 を推奨とだけ) | 未決 | 低 | 読んだ | 文書を修正 |
| F62 | 自由 | SPEC§15.5 × RR | 4401 は「期限切れ」か「失効」か | 根拠(両方の定義がある) | 文書内の食い違い | 低 | 読んだ | 文書を修正 |
| F63 | 自由 | SPEC§15.6 | rateLimiter / healthcheck は実装されているか | 黙(should) | 文書どおり | - | 読んだ | - |
| F64 | 自由 | SPEC§4.1/§7.1 × RR | sessionGraceMs, expParseFailurePolicy, onEvent は SPEC の option 一覧にあるか | 根拠(RR にあり、SPEC にない) | 文書内の食い違い | 低 | 読んだ | 文書を修正 |
| F65 | 自由 | RR × SPEC | disconnect() の説明はどこにあるか | 黙(§3.7 で名前だけ出る) | 実装だけ | - | 読んだ | - |
| F66 | 自由 | RL Vue 例 | ref.value?.login() は @wc-bindable/vue の戻り値で動くか | 根拠 | 食い違い | 中 | 動かした | 文書を修正 |
| F67 | 自由 | RR connect | remote-url を変えたあとの reconnect() はどの URL を使うか | 黙 | 実装だけ | - | 読んだ | - |
| F68 | 自由 | SPEC§4.4 | port が使用中のとき createAuthenticatedWSS は reject するか | 黙(already bound) | 食い違い | 低 | 動かした | 文書を修正 |
| F69 | 自由 | RR auth0-config | config の取得が失敗したとき gate はどうなるか、やり直せるか | 黙 | ほかの文書だけ | - | 読んだ | - |
| F70 | 自由 | RR auth0-config | config の一部の値が欠けているとき | 黙 | 実装だけ | - | 読んだ | - |
| W01 | 待ち | SPEC§3.3 | token 取得(getTokenSilently)が返らないとき connect() はいつ諦めるか | 黙 | 見ていない | - | 見ていない | - |
| W02 | 待ち | SPEC§3.3 | WebSocket の open も error も来ないとき connect() はいつ諦めるか | 黙 | 未決 | 低 | 動かした | 残した |
| W03 | 待ち | RR ready | open の後、sync が来ないとき session はいつ諦めるか(connecting のまま) | 黙 | 食い違い | 中 | 動かした | コードを修正 |
| W04 | 待ち | RR ready | sync の前にサーバーが閉じたとき session は error になるか | 黙 | 未決 | 中 | 動かした | コードを修正 |
| W05 | 待ち | SPEC§3.4.1 | refresh の応答が来ないとき | 根拠(30 秒で reject) | 文書どおり | - | 読んだ | - |
| W06 | 待ち | SPEC§3.4.1 | refresh の応答が 30 秒の後に届いたとき | 黙 | 見ていない | - | 見ていない | - |
| W07 | 待ち | SPEC§3.4.1 | refresh の token 取得中に接続が入れ替わったら、どの接続へ送るか | 黙 | 未決 | 低 | 動かした | コードを修正 |
| W08 | 待ち | SPEC§3.4.1 | refresh を同時に 2 回呼ぶと | 黙 | 実装だけ | - | 動かした | - |
| W09 | 待ち | SPEC§3.4.1 server | onTokenRefresh が終わらないとき | 黙 | 未決 | 低 | 動かした | 残した |
| W10 | 待ち | SPEC§3.4.1 server | onTokenRefresh の実行中に 2 つ目の auth:refresh が来たら | 黙 | 実装だけ | - | 動かした | - |
| W11 | 待ち | SPEC§3.4.1 server | onTokenRefresh の実行中に接続が切れたら | 黙 | 実装だけ | - | 動かした | - |
| W12 | 待ち | SPEC§4.2 | JWT 検証(JWKS 取得)が終わらないとき接続はどうなる | 黙 | 見ていない | - | 見ていない | - |
| W13 | 待ち | SPEC§4.2 | 検証中に届いた frame(sync など)は捨てるか溜めるか | 黙 | 未決 | 中 | 動かした | コードを修正 |
| W14 | 待ち | SPEC§4.2 | 検証中に未認証のクライアントが大量の frame を送ったら | 黙 | 実装だけ | - | 読んだ | - |
| W15 | 待ち | SPEC§4.2 | 検証中にクライアントが切断したら createCores は呼ばれるか | 黙 | 見ていない | - | 見ていない | - |
| W16 | 待ち | RL popup | popup が放置されたとき | 根拠(PopupTimeoutError が error に) | 見ていない | - | 見ていない | - |
| W17 | 待ち | RL initialize | 初期化(SDK の読み込み、checkSession)が終わらないとき loading はどうなる | 黙 | 見ていない | - | 見ていない | - |
| W18 | 待ち | RR session | target の connectedCallbackPromise が終わらないとき | 黙 | 見ていない | - | 見ていない | - |
| W19 | 待ち | RR session | payload child の定義が登録されない(whenDefined が返らない)とき | 黙 | 実装だけ | - | 読んだ | - |
| W20 | 待ち | SPEC§3.7 | session の handshake 中に session が終わったら | 根拠(開いたら閉じる) | 文書どおり | - | 読んだ | - |
| W21 | 待ち | SPEC | connect() の実行中に logout() したら | 黙 | 実装だけ | - | 動かした | - |
| W22 | 待ち | SPEC | refreshToken() の実行中に logout() したら | 黙 | 実装だけ | - | 動かした | - |
| W23 | 待ち | SPEC | connect() を続けて 2 回呼んだら、1 回目の Promise はどうなる | 黙 | 実装だけ | - | 動かした | - |
| W24 | 待ち | RR auth0-config | config の応答が来ないとき loading はどうなる | 黙 | 未決 | 低 | 動かした | 残した |
| W25 | 待ち | RR auth0-config | src を変えたとき、古い応答が後から届いたら | 黙 | 実装だけ | - | 読んだ | - |
| W26 | 待ち | RR command | invoke の応答が来ないとき forwarder はいつ諦めるか | 黙 | 食い違い | 中 | 動かした | コードを修正 |
| W27 | 待ち | SPEC§15.5 | 期限切れ timer と refresh が行き違ったとき(期限直前に届いた refresh の検証中に期限が来る) | 黙(hook の間だけ守ると書いてある) | 実装だけ | - | 読んだ | - |
| W28 | 待ち | SPEC§3.4.1 | scheduler の backoff 中に session が終わって別の接続ができたら | 根拠(dispose せよ) | 文書どおり | - | 読んだ | - |
| P01 | 相手側 | SPEC§3.4.1 | refresh が時間切れだがサーバーは受理していた(応答だけ失われた)とき、getTokenExpiry は | 黙 | 実装だけ | - | 読んだ | - |
| P02 | 相手側 | SPEC§3.4.1 | refresh がサーバーに届いていないとき | 根拠(reconnect の段へ) | 食い違い | 中 | 動かした | コードを修正 |
| P03 | 相手側 | RR command | 接続が切れたとき、サーバーが処理済みの command は再送してよいか | 黙 | 未決 | 低 | 読んだ | 残した |
| P04 | 相手側 | SPEC§3.4.2 | reconnect の後、古い接続のサーバー側がまだ生きているとき(half-open)、Core が 2 つ並ぶか | 根拠(§6.2.1: already disposed) | 見ていない | - | 見ていない | - |
| P05 | 相手側 | SPEC | 回線が無言で切れた(half-open)とき、サーバーは接続をいつ閉じるか(ping なし) | 黙(期限の 4401 まで) | ほかの文書だけ | - | 読んだ | - |
| P06 | 相手側 | SPEC | 回線が無言で切れたとき、クライアントの connected はいつ false になるか | 黙 | 見ていない | - | 見ていない | - |
| P07 | 相手側 | RL logout | Auth0 側の logout は済んだが戻れなかったとき | 黙 | 見ていない | - | 見ていない | - |
| V01 | 値 | RR/RL token | gate が remote のとき、Core の token-changed イベントは要素から見えるか | 根拠(token は見えない) | 文書どおり | - | 動かした | - |
| V02 | 値 | RL/RR mode | 接続中に mode を remote から local に変えたら token は見えるか | 黙 | 実装だけ | - | 動かした | - |
| V03 | 値 | RL/RR mode | remote-url を空から非空(またはその逆)へ動的に変えたら mode は変わるか、接続中なら | 根拠(表)/接続中は黙 | 実装だけ | - | 読んだ | - |
| V04 | 値 | SPEC§3.4.1 | getTokenExpiry と、サーバーが守る期限は常に同じか(reconnect 失敗の後) | 根拠(commit は受理後) | 文書どおり | - | 読んだ | - |
| V05 | 値 | RR user × UserContext | 画面の user(ID token)とサーバーの user(access token)が違うユーザーになることはあるか | 黙 | 未決 | 高 | 動かした | コードを修正 |
| V06 | 値 | RR connected | logout() の直後、close イベントの前の connected | 根拠(false を出す) | 文書どおり | - | 動かした | - |
| V07 | 値 | RR ready × connected | reconnect() で session の接続を入れ替えた間、ready は true のままか | 黙 | 食い違い | 中 | 動かした | コードを修正 |
| V08 | 値 | RR payload | logout 後、payload child の古い値は消えるか(bind している UI に通知は出るか) | 根拠(own property を消す)/通知は黙 | 未決 | 中 | 動かした | コードを修正 |
| V09 | 値 | RR payload | 宣言した property 名が HTMLElement の組み込み(title, hidden, id)と重なったら | 黙 | 見ていない | - | 見ていない | - |
| V10 | 値 | RR payload | 同じ名前が property と command の両方にあったら | 黙 | 見ていない | - | 見ていない | - |
| V11 | 値 | RR payload | 宣言した event 名がほかと重なる / bubbles して session や gate の listener に届くか | 黙 | 見ていない | - | 見ていない | - |
| V12 | 値 | SPEC session.user | refresh 後、onTokenRefresh なしで権限が減ったとき Core は古い権限で動き続けるか | 根拠(drift すると書いてある) | 文書どおり | - | 動かした | - |
| V13 | 値 | RL trigger | trigger=true のまま redirect で戻る / bfcache で戻ったとき trigger と loading は | 黙 | 見ていない | - | 見ていない | - |
| V14 | 値 | RL client | remote で authEl.client から token を取れるか | 根拠(§9.0 は取れると認める)/RR は every place is closed | 文書内の食い違い | 低 | 動かした | 文書を修正 |
| V15 | 値 | SPEC§3.3 | 1 つの token で複数の接続を張れるか | 黙 | 実装だけ | - | 動かした | - |
| I01 | 入力 | SPEC§3.4.1 | token の寿命が 24.8 日を超えるとき scheduleTokenRefresh の setTimeout は | 黙 | 未決 | 中 | 動かした | 文書を修正 |
| I02 | 入力 | RR expiry | サーバーの期限 timer が 2^31 ms を超えるとき | 黙 | 未決 | 中 | 動かした | コードを修正 |
| I03 | 入力 | RR sessionGraceMs | 負の数 | 黙 | 未決 | 低 | 動かした | コードを修正 |
| I04 | 入力 | RR sessionGraceMs | NaN | 黙 | 未決 | 低 | 動かした | コードを修正 |
| I05 | 入力 | RR sessionGraceMs | Infinity | 黙 | 実装だけ | - | 動かした | - |
| I06 | 入力 | RR sessionGraceMs | 0 | 根拠(enforcement を無効にする) | 文書どおり | - | 動かした | - |
| I07 | 入力 | RR minRefreshIntervalMs | NaN / 負 | 黙 | 未決 | 低 | 動かした | コードを修正 |
| I08 | 入力 | RR maxPayload | 0 | 黙 | 未決 | 低 | 動かした | コードを修正 |
| I09 | 入力 | RR maxPayload | NaN / Infinity | 黙 | 未決 | 低 | 動かした | コードを修正 |
| I10 | 入力 | RR clockTolerance | 書式が不正("30 sec!" など) | 黙 | 実装だけ | - | 動かした | - |
| I11 | 入力 | RR clockTolerance | 極端に大きい / Infinity | 黙 | 実装だけ | - | 動かした | - |
| I12 | 入力 | RR expParseFailurePolicy | 綴り違い("Close", "deny") | 黙 | 未決 | 低 | 読んだ | コードを修正 |
| I13 | 入力 | RR allowedOrigins | 空配列 | 黙 | 食い違い | 中 | 動かした | コードを修正 |
| I14 | 入力 | RR allowedOrigins | 末尾スラッシュつき、大文字 | 黙 | 実装だけ | - | 動かした | - |
| I15 | 入力 | RR allowedOrigins | 文字列を直接渡す(配列でない) | 黙 | 未決 | 低 | 動かした | コードを修正 |
| I16 | 入力 | RR allowedOrigins | "*" | 黙 | 実装だけ | - | 動かした | - |
| I17 | 入力 | RR mode | "Remote" や綴り違い(remote-url あり)→ token が見える側に倒れるか | 黙 | 実装だけ | - | 読んだ | - |
| I18 | 入力 | RR remote-url | 空白だけ / http:// / 不正な URL | 黙 | 未決 | 低 | 動かした | コードを修正 |
| I19 | 入力 | RL popup | popup="false" | 黙 | 未決 | 低 | 動かした | コードを修正 |
| I20 | 入力 | RL use-refresh-tokens | "False" / "0" / "no" | 黙 | 食い違い | 中 | 動かした | 文書を修正 |
| I21 | 入力 | RL cache-location | "localStorage"(大文字違い)や未知の値 | 黙 | 実装だけ | - | 読んだ | - |
| I22 | 入力 | RL domain | "https://..." つき、末尾スラッシュ | 黙 | 実装だけ | - | 動かした | - |
| I23 | 入力 | SPEC auth0Domain | "https://..." つき、末尾スラッシュ(サーバー側) | 黙 | 実装だけ | - | 動かした | - |
| I24 | 入力 | RL trigger | 文字列 "false" / 0 / undefined を書いたとき | 黙 | 未決 | 低 | 動かした | コードを修正 |
| I25 | 入力 | RR auto-connect | "False" / "0" | 黙 | 食い違い | 中 | 動かした | 文書を修正 |
| I26 | 入力 | SPEC§4.4 extractTokenFromProtocol | ヘッダが複数の protocol を含む / 配列 | 黙 | 実装だけ | - | 動かした | - |
| I27 | 入力 | SPEC§4.4 extractTokenFromProtocol | bearer が 2 つある | 黙 | 実装だけ | - | 動かした | - |
| I28 | 入力 | SPEC§4.4 extractTokenFromProtocol | ヘッダがない / prefix だけ | 黙(sample は throw を前提) | 実装だけ | - | 動かした | - |
| I29 | 入力 | SPEC§4.2 | exp がない / 数値でない token | 根拠(expParseFailurePolicy) | 文書どおり | - | 読んだ | - |
| I30 | 入力 | SPEC§4.2 | exp が極端に大きい(ミリ秒で入っている) | 黙 | 未決 | 低 | 動かした | コードを修正 |
| I31 | 入力 | SPEC§4.2 | permissions が文字列のとき | 根拠(normalize で空) | 文書どおり | - | 動かした | - |
| I32 | 入力 | SPEC§4.2 | rolesClaim の key はあるが値が不正なとき legacy roles に落ちるか | 根拠(absent のときだけ fallback) | 文書どおり | - | 動かした | - |
| I33 | 入力 | RR payload | properties が空の Core(command だけ)で ready は true になるか | 黙 | 文書どおり | - | 動かした | - |
| I34 | 入力 | RR | getToken({detailedResponse:true}) のように SDK の option を渡したら | 黙 | 未決 | 低 | 動かした | 残した |
| I35 | 入力 | SPEC§5.2 | auth:refresh という名前の command を Core が宣言したら | 根拠(reserved)/衝突時は黙 | 文書どおり | - | 動かした | - |
| N01 | 言い切り | RR | Application code does not see the token × DOM イベントの detail | 根拠 | 文書どおり | - | 動かした | - |
| N02 | 言い切り | RR minRefreshIntervalMs | Defends against hostile probe × 失敗し続ける refresh(成功の間隔しか数えない) | 根拠 | 食い違い | 低 | 動かした | 文書を修正 |
| N03 | 言い切り | RR expParseFailurePolicy | does not become unbounded × sessionGraceMs=0 | 黙 | 文書どおり | - | 読んだ | - |
| N04 | 言い切り | RR | session は自分が開いていない接続を閉じない × reconnect | 根拠 | 文書どおり | - | 読んだ | - |
| N05 | 言い切り | RL Error contract | login() は Auth0 のエラーで throw しない × 初期化失敗後の login() | 根拠 | 食い違い | 低 | 動かした | 文書を修正 |
| N06 | 言い切り | RL Error contract | login() は throw しない × domain なし | 根拠(missing domain は throw) | 食い違い | 低 | 動かした | 文書を修正 |
| N07 | 言い切り | SPEC§3.4.1 | No in-flight command loss × refresh 中の期限切れ | 根拠 | 見ていない | - | 見ていない | - |
| N08 | 言い切り | SPEC§3.4.1 | cleanup は全経路で走る | 根拠 | 食い違い | 低 | 動かした | コードを修正 |
| N09 | 言い切り | SPEC§3.4.1 | Core instances are never reconstructed × sub 不一致 | 根拠 | 文書どおり | - | 動かした | - |
| N10 | 言い切り | SPEC§9.0 | token は DevTools の component tree に出ない × attribute / private field | 根拠 | 文書どおり | - | 読んだ | - |
| N11 | 言い切り | SPEC§9.0 | cacheLocation memory では token が残らない × localstorage 指定 | 根拠 | 文書どおり | - | 読んだ | - |
| N12 | 言い切り | RR | connect の失敗で authEl.error は null のまま × token 取得失敗 | 根拠 | 文書どおり | - | 動かした | - |
| N13 | 言い切り | RR config | not secrets: exposeAuthConfig に秘密の値を渡したら外に出るか | 根拠(入れるなと書いてある)/防ぐかは黙 | 実装だけ | - | 読んだ | - |
| N14 | 言い切り | RR | 1 gate = 1 connection = 1 proxy × 同時 connect | 根拠 | 文書どおり | - | 読んだ | - |
| N15 | 言い切り | RL auth0-logout | typo で別の要素を logout することはない × target="" | 黙 | 未決 | 低 | 動かした | 残した |
| C01 | コールバック | RR onEvent | onEvent が例外を投げたら接続・プロセスはどうなる | 黙 | 未決 | 高 | 動かした | コードを修正 |
| C02 | コールバック | RR onEvent | onEvent が reject する Promise を返したら | 黙 | 未決 | 高 | 動かした | コードを修正 |
| C03 | コールバック | SPEC onTokenRefresh | hook が例外を投げたら | 根拠(rollback) | 文書どおり | - | 動かした | - |
| C04 | コールバック | SPEC onTokenRefresh | hook が Core を途中まで更新して例外を投げたら、Core は戻るか | 黙 | 実装だけ | - | 読んだ | - |
| C05 | コールバック | RR session | authenticated-changed の listener の中で logout() / start() を呼ぶ(再入) | 黙 | 見ていない | - | 見ていない | - |
| C06 | コールバック | RR session | ready-changed の listener の中で session.remove() する(再入) | 黙 | 見ていない | - | 見ていない | - |
| C07 | コールバック | SPEC | 利用者の listener が例外を投げたら後続の状態更新は止まるか(dispatchEvent) | 黙 | 見ていない | - | 見ていない | - |
| C08 | コールバック | SPEC ws | 1 つの接続の異常(上限超え、不正 frame、socket error)でプロセスは落ちるか | 黙 | 実装だけ | - | 動かした | - |
| C09 | コールバック | SPEC ws | server 側 Core の command が例外を投げたら | 根拠(throw で返る) | 文書どおり | - | 動かした | - |
| C10 | コールバック | RR | 破棄の後で始まっていた init / fetch が終わったら状態を書き換えるか | 黙 | 実装だけ | - | 読んだ | - |
