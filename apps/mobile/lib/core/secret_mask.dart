// Passwords, keys and tokens in a text a person wrote or pasted, masked before the phone shows it. The rules are
// packages/core-protocol/src/secret-mask.ts, name by name, and each is explained there; both run the examples in
// secret-cases.json. The server masks again before it keeps anything.

/// What a masked secret becomes (core-protocol SECRET_MASK).
const secretMask = '********';

const _zh = r'\u2018-\u201d\u2026\u3000-\u303f\u3400-\u9fff\uff00-\uffef';
const _sp = r'[ \t]{0,20}';
const _accountZh = '(?:账号|帐号|账户|用户名)';
const _accountEn = '(?:account|username|login)';
const _password = '(?:密码|口令|password|passwd|passphrase|pwd)';
const _word =
    r'(?:密码|口令|密钥|秘钥|password|passwd|passphrase|pwd|secret'
    r'|(?<!(?:page|next|continuation|cursor|sync)[_-]?)token|(?:api|access|private)[ _-]?key)';
const _bare =
    r'''(?:(?!\\{0,8}["'\x60]\s{0,8}[,}\]:]|,\s{0,8}\\{0,8}["']|[}\])]{1,9}(?:[\s,;}\])'''
    '$_zh'
    r''']|$)|&[\w.-]{1,64}=)[^\s'''
    '$_zh'
    '])+';

String _quoted(String open) =>
    r'''(\\{0,4}["'\x60])((?:(?!'''
    '$open'
    r')(?:\\.|[^\\\n])){1,4000})'
    '$open';

RegExp _re(String s) => RegExp(s, caseSensitive: false);

final _knownToken = RegExp(
  r'\b(?:glpat-|gh[pousr]_|github_pat_|cc_run_key_|xox[abp]-|sk-(?=[\w-]{0,200}\d))[\w-]{8,}'
  r'|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bLTAI[A-Za-z0-9]{12,}|\bAIza[\w-]{35}'
  r'|(?:(?<![\w-])eyJ[\w-]{5,}|eyJ[\w-]{5,300})\.[\w-]{5,}\.[\w-]*',
);
final _notSecret = _re(
  r'^(?:\*{3}|\.{3}|\$[{(]|\$\w+$|\{\{|\{\w*\}$|%[A-Z_]+%|<[\w -]+>'
  r'|(?:process|req|res|response|this|props|state|data|config|window|user|self)\.[a-z_]'
  r'|[a-z_$][\w$]*(?:\.[\w$]+)*\(|[a-z_$]+(?:[!?]?\.[a-z_$]+)+[!,;)]*$|(?:await|new|async|the|only)$'
  r'|[\w.@-]+(?:\/[\w.@-]+)+\.[a-z]{2,5}$|(?:HS|RS|ES|PS|SHA|AES|X|Ed)-?\d{3,5}$'
  r'|(?:null|undefined|nil|none|true|false|string|number|boolean|object|required|optional|empty|invalid|incorrect'
  r'|wrong|expired|missing|error|failed|failure|success|ok)(?:[^\w-]|$)'
  r'|\d{1,3}(?:[-~.]\d{1,3})?(?:\D|$))',
);
final _hasZh = RegExp('[$_zh]');
final _numberOrSign = RegExp(r'[\d!@#$%^&*]');
final _reference = RegExp(
  r'^(?:[A-Z][A-Z0-9]*-\d+(?![\w-])|(?:19|20)\d\d[-/.]\d|[/.~]|https?:|[\w.+-]+@[\w-]+\.[\w.]+$)',
);
final _end = RegExp(r'^[ \t]*(?:$|[\r\n，。；！？、）,;!?)])');

final _keyBlock = RegExp(r'-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)');
final _urlPassword = _re(
  r'''((?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@"'<>?#'''
  '$_zh'
  r''']{0,200}:)([^\s/"'<>?#'''
  '$_zh'
  ']{1,400})@',
);
final _bearer = _re(r'\b((?:Bearer|Basic)\s{1,5})([\w.~+/=-]{8,})');
final _keyValue = _re(
  r'''(["'](?:key|name|field|label)["']\s{0,20}:\s{0,20}["'][^"'\n]{0,100}'''
  '$_word'
  r'''["']\s{0,20},\s{0,40}["']value["']\s{0,20}:\s{0,20})'''
  '${_quoted(r'\2')}',
);
final _both = _re(
  '((?:$_accountZh$_sp()|(?:$_accountEn|user)$_sp)(?:[/／和、&+]()$_sp)?$_password$_sp(?:是|为)?$_sp([:：=]?)$_sp)'
  r'([^\s/／|,，'
  '$_zh]{1,200})(?:($_sp[/／|,，、]$_sp'
  r'|[ \t]{1,5})('
  '$_bare))?',
);
final _named = _re(
  '((?<!(?:$_accountZh|$_accountEn|user)[/／和、&+ ]{0,3})($_word)'
  r'''(?:\\{0,4}["'\x60])?[*_]{0,3}'''
  '$_sp(?:(?:是|为)$_sp)?(?:=>|:=|[:：=]{1,3})$_sp'
  r'(?:[*_]{1,3}[ \t]{1,5})?[（【「『“‘]?)(?:'
  '${_quoted(r'\3')}|($_bare))',
);
final _said = _re(
  '($_word$_sp(?:(?:应该|现在|目前|默认|暂时|还|就|都|仍)?'
  '(?:是|为|改成了?|改为了?|换成了?|设成了?|设为了?|重置成了?|重置为了?)'
  r'|\b(?:is|was)\b|\|)'
  '$_sp'
  r'''[（【「『“‘"'\x60]?)('''
  '$_bare)',
);
final _pair = _re(
  '((?:($_accountZh)|$_accountEn)$_sp(?:[:：=]$_sp)?'
  r'[\w.@+-]{1,200}'
  '$_sp[/:：|]$_sp)($_bare)',
);
final _next = _re(
  '((?:(?:$_accountZh|$_accountEn)$_sp(?:[:：=]$_sp)?'
  r'[\w.@+-]{1,200}[\s，、,/|;；]{1,5}'
  '$_password'
  r'|(?:^|[\s，。；、,;（(])(?:登录|初始|默认|测试|新|旧)?(?:密码|口令)|(?:^|\n)[ \t]{0,20}'
  '$_password)(?:$_sp[:：]?$_sp'
  r'\r?\n[ \t]{0,20}|[ \t]{1,20}))('
  '$_bare)',
);

final _field = RegExp(r'^[\w.-]{1,64}=');

/// How a token starts: one even with Chinese in it.
final _tokenStart = RegExp(r'^(?:glpat-|gh[pousr]_|github_pat_|xox[abp]-|sk-)');

bool _isSecret(String v) => v.length > 2 && !_notSecret.hasMatch(v) && !_hasZh.hasMatch(v[0]);

bool _looksRandom(String v) => v.length > 3 && _numberOrSign.hasMatch(v) && _isSecret(v) && !_reference.hasMatch(v);

String _keep(bool yes, Match m) => yes ? '${m[1]}$secretMask' : m[0]!;

String _maskBoth(Match m) {
  final (all, a, x, sep, y) = (m[0]!, m[1]!, m[5]!, m[6], m[7]);
  if (y != null && y.startsWith('***')) return all;
  // `user=…` after a space is the next field, not the password
  final next = sep != null && sep.trim().isEmpty && _field.hasMatch(y ?? '');
  if (sep != null && y != null && !next && (_looksRandom(y) || (sep.trim().isNotEmpty && _isSecret(y)))) {
    return '$a${m[2] == null && m[3] == null ? secretMask : x}$sep$secretMask';
  }
  final secret = m[4]!.isNotEmpty ? _isSecret(x) : _looksRandom(x);
  return secret ? '$a$secretMask${all.substring(a.length + x.length)}' : all;
}

String _maskNamed(Match m) {
  final (all, a, word, q, inside) = (m[0]!, m[1]!, m[2]!, m[3], m[4]);
  if (inside != null &&
      _hasZh.hasMatch(inside) &&
      !_tokenStart.hasMatch(inside) &&
      !_looksRandom(inside.split(_hasZh).first)) {
    return all;
  }
  final v = inside ?? m[5]!;
  final plain = RegExp(r'token$', caseSensitive: false).hasMatch(word)
      ? RegExp(r'^[\d.,]+[kmw%]?[,;.]?$', caseSensitive: false).hasMatch(v)
      : word.toLowerCase() == 'pwd' && RegExp('^[/~]').hasMatch(v);
  if (plain || !_isSecret(v)) return all;
  return q == null ? '$a$secretMask' : '$a$q$secretMask$q';
}

/// What follows a match, as far as it takes to see whether the sentence ends there.
String _after(Match m) => m.input.substring(m.end, m.end + 20 > m.input.length ? null : m.end + 20);

String _mask(String text) => text
    .replaceAllMapped(_keyBlock, (m) => m[0]!.replaceAll(RegExp(r'[^\r\n]+'), secretMask))
    .replaceAll(_knownToken, secretMask)
    .replaceAllMapped(_urlPassword, (m) => RegExp(r'^\*{3}|^\d+[,;]$').hasMatch(m[2]!) ? m[0]! : '${m[1]}$secretMask@')
    .replaceAllMapped(_bearer, (m) => _keep(RegExp(r'[\d=]').hasMatch(m[2]!), m))
    .replaceAllMapped(_keyValue, (m) => _isSecret(m[3]!) ? '${m[1]}${m[2]}$secretMask${m[2]}' : m[0]!)
    .replaceAllMapped(_both, _maskBoth)
    .replaceAllMapped(_named, _maskNamed)
    .replaceAllMapped(_said, (m) {
      final v = m[2]!;
      return _keep(
        _looksRandom(v) ||
            (RegExp('^(?:密码|口令).*[是为成]').hasMatch(m[1]!) &&
                RegExp(r'^[a-z]{4,}$', caseSensitive: false).hasMatch(v) &&
                _isSecret(v) &&
                _end.hasMatch(_after(m))),
        m,
      );
    })
    .replaceAllMapped(
      _pair,
      (m) => _keep(!m[3]!.startsWith('/') && (m[2] != null ? _isSecret(m[3]!) : _looksRandom(m[3]!)), m),
    )
    .replaceAllMapped(_next, (m) => _keep(_looksRandom(m[2]!), m));

/// The text with what looks like a password masked, and the 1-based numbers of the lines that changed.
({String text, List<int> lines}) maskSecrets(String text) {
  final out = _mask(text);
  if (out == text) return (text: text, lines: const []);
  final was = text.split('\n');
  final now = out.split('\n');
  return (
    text: out,
    lines: [
      for (var i = 0; i < now.length; i++)
        if (now[i] != was[i]) i + 1,
    ],
  );
}
