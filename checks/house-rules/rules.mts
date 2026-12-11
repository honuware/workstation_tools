// The house rules a regex can check reliably. Each rule names where it comes from (a CLAUDE.md
// line, a plan section or a memory note); a rule with no source is not added (tests enforce it).
//
// Sources, abbreviated in the `source` strings:
//   knottyyoga/CLAUDE.md, knottyyoga/ui/CLAUDE.md, server_components/CLAUDE.md,
//   communityfinder/CLAUDE.md, workstation_tools/CLAUDE.md
//   memory:<name> = C:\Users\mason\.claude\projects\...\memory\<name>.md
//   plan D19.x = "Better using Claude for Agentic development.md"

import type { FileContext, Hit, Rule } from './lib.mts';
import { isCppProductionCode, isCppSource, isCppTestCode, lineOfOffset, scanLines } from './lib.mts';

type View = 'raw' | 'noComments' | 'code';

function viewOf(context: FileContext, view: View): string {
  return view === 'raw' ? context.raw : view === 'noComments' ? context.noComments : context.code;
}

type LineRuleOptions = {
  id: string;
  source: string;
  message: string;
  applies: (path: string) => boolean;
  view: View;
  pattern: RegExp;
  // Return a replacement message to keep the hit, or undefined to drop it.
  keep?: (line: string, match: RegExpExecArray) => string | undefined | true;
};

function lineRule(options: LineRuleOptions): Rule {
  return {
    id: options.id,
    source: options.source,
    message: options.message,
    applies: options.applies,
    run(context) {
      const text = viewOf(context, options.view);
      const lines = text.split('\n');
      const hits: Hit[] = [];
      for (const { line, match } of scanLines(text, options.pattern)) {
        const verdict = options.keep ? options.keep(lines[line - 1], match) : true;
        if (verdict === undefined) continue;
        hits.push({ line, message: typeof verdict === 'string' ? verdict : undefined });
      }
      return hits;
    },
  };
}

const cppAny = isCppSource;
const inFolder = (path: string, folder: string): boolean => path.includes('/' + folder + '/') || path.startsWith(folder + '/');
const isPreprocessorLine = (line: string): boolean => /^\s*#/.test(line);

const KNOTTY_CLAUDE = 'knottyyoga/CLAUDE.md';

// ---------------------------------------------------------------------------------------------
// C++: API pitfalls
// ---------------------------------------------------------------------------------------------

const errorResponseServerError = lineRule({
  id: 'cpp-error-response-server-error',
  source: `${KNOTTY_CLAUDE} "ErrorResponse API" (WRONG: ServerError); server_components/CLAUDE.md "Common C++ API pitfalls"`,
  message: 'ErrorResponse::ServerError does not exist; use ErrorResponse::InternalError (500)',
  applies: cppAny,
  view: 'code',
  pattern: /\bErrorResponse::ServerError\b/,
});

const jsonValueNonexistentApi = lineRule({
  id: 'cpp-json-value-nonexistent-api',
  source: `${KNOTTY_CLAUDE} "Json::Value API" (WRONG patterns); server_components/CLAUDE.md "Common C++ API pitfalls"`,
  message: 'not a Json::Value API: use Get<int64_t>(), GetArray().size(), Json::Value(Json::JsonObject{...}), Json::JsonArray',
  applies: cppAny,
  view: 'code',
  pattern: /\.GetInt64\s*\(|\.ArraySize\s*\(|\bJson::Value::Object\s*\(|\bJson::ValueArray\b/,
});

const expectsValidationErrorAs422 = lineRule({
  id: 'cpp-test-expects-422',
  source: 'memory:error_response_status_codes (ValidationError is 400, not 422)',
  message: 'no ErrorResponse helper returns 422: ValidationError and BadRequest are 400',
  applies: (path) => isCppSource(path) && isCppTestCode(path),
  view: 'code',
  pattern: /\bcode\b[^;\n]*\b422\b|\b422\b[^;\n]*\bcode\b/,
});

const mailSenderAddressUnqualified = lineRule({
  id: 'cpp-mail-load-sender-address-unqualified',
  source: 'server_components/CLAUDE.md "String / email formatting" (leading ::Mail::); memory:reference_mail_sender_tenant_branding',
  message: 'write ::Mail::LoadSenderAddress with the leading :: (nested namespaces can shadow Mail)',
  applies: cppAny,
  view: 'code',
  pattern: /(?<![:\w])Mail::LoadSenderAddress\b/,
});

const boolComparedToTrueString = lineRule({
  id: 'cpp-bool-compared-to-true-string',
  source: 'memory:gotcha_postgres_bool_is_t (a bool column reads "t"/"f"; use StringToBool)',
  message: 'compare a boolean column with StringToBool(...), never == "true"/"false" (Postgres gives "t"/"f")',
  applies: isCppProductionCode,
  view: 'noComments',
  pattern: /[!=]=\s*"(?:true|false)"|"(?:true|false)"\s*[!=]=/,
});

const hardCodedPermissionOrRoleId = lineRule({
  id: 'cpp-hardcoded-permission-or-role-id',
  source: 'memory:gotcha_never_hardcode_permission_or_role_ids (resolve by name; ids shift)',
  message: 'a permission/role id written as a number silently becomes a different permission; resolve it by name',
  applies: isCppProductionCode,
  view: 'code',
  pattern: /\b(?:const|constexpr)\s+(?:static\s+)?(?:int64_t|int|long|auto)\s+k\w*(?:Permission|Role)Id\w*\s*=\s*\d+/,
});

const returnedLambdaRefCapture = lineRule({
  id: 'cpp-returned-lambda-ref-capture',
  source: 'memory:gotcha_returned_lambda_captures_by_ref (a returned lambda must not [&]-capture the factory\'s parameters)',
  message: 'a lambda returned with [&] captures the function\'s parameters by reference and dangles; capture by value',
  applies: isCppProductionCode,
  view: 'code',
  pattern: /\breturn\s*\[\s*&\s*\]/,
  keep: (line) => (/\}\s*\(/.test(line) ? undefined : true),
});

const mailSenderRules = [mailSenderAddressUnqualified];

// ---------------------------------------------------------------------------------------------
// C++: Windows traps (6e.1)
// ---------------------------------------------------------------------------------------------

const WINDOWS_MACRO_IDENTIFIERS = ['far', 'near', 'small', 'interface', 'DELETE', 'IN', 'OUT', 'OPTIONAL', 'CONST'];

const windefMacroIdentifier = lineRule({
  id: 'cpp-windef-macro-identifier',
  source: 'memory:gotcha_windef_legacy_macros (windef.h/winnt.h macros: far near DELETE IN OUT OPTIONAL CONST interface small); plan 6e.1',
  message: 'identifier is a windows.h macro and vanishes on Windows only',
  applies: cppAny,
  view: 'code',
  pattern: new RegExp(`\\b(?:${WINDOWS_MACRO_IDENTIFIERS.join('|')})\\b`),
  keep: (line, match) => {
    if (isPreprocessorLine(line)) return undefined;
    if (/HTTPMethod::\s*$/.test(line.slice(0, match.index))) return undefined; // the HTTPMethod rule reports it
    return `'${match[0]}' is a windows.h macro and vanishes on Windows only; rename it`;
  },
});

const HTTP_METHOD_PASCAL = /^[A-Z][a-z]+$/;

const crowHttpMethodCase = lineRule({
  id: 'cpp-crow-httpmethod-case',
  source: 'memory:gotcha_crow_httpmethod_pascalcase; server_components/CLAUDE.md and communityfinder/CLAUDE.md "Windows / Crow gotcha"; plan 6e.1',
  message: 'use the PascalCase crow::HTTPMethod alias (Post, Get, Put, Patch, Delete, Head, Options)',
  applies: cppAny,
  view: 'code',
  pattern: /\bHTTPMethod::(\w+)/,
  keep: (_line, match) =>
    HTTP_METHOD_PASCAL.test(match[1]) ? undefined : `HTTPMethod::${match[1]} must be PascalCase (HTTPMethod::${match[1][0].toUpperCase()}${match[1].slice(1).toLowerCase()}); the all-caps half of the enum vanishes on Windows`,
});

// `_putenv_s(name, "")` is also how Windows code UNSETS a variable, written beside the POSIX
// `unsetenv(name)`. That pair is the right form, so a `_putenv_s(x, "")` with an `unsetenv`
// within a dozen lines is the Windows half of an unset and is not reported.
const putenvEmpty: Rule = {
  id: 'cpp-putenv-empty-value',
  source: 'memory:gotcha_putenv_empty_env_var (_putenv_s(name, "") removes the variable on Windows; setenv keeps it); plan 6e.1',
  message: 'setting an environment variable to "" differs by platform (Windows removes it); test only a real value and the unset case',
  applies: cppAny,
  run(context) {
    const codeLines = context.code.split('\n');
    const hits: Hit[] = [];
    for (const { line, match } of scanLines(context.noComments, /\b_putenv_s\s*\([^;]*,\s*""\s*\)|\bsetenv\s*\([^;]*,\s*""\s*,/)) {
      if (match[0].startsWith('_putenv_s')) {
        const nearby = codeLines.slice(Math.max(0, line - 13), line + 12).join('\n');
        if (/\bunsetenv\s*\(/.test(nearby)) continue;
      }
      hits.push({ line });
    }
    return hits;
  },
};

// ---------------------------------------------------------------------------------------------
// C++: testing conventions
// ---------------------------------------------------------------------------------------------

const testFixtures = lineRule({
  id: 'cpp-test-fixture',
  source: `${KNOTTY_CLAUDE} "Testing Conventions" (No test fixtures); server_components/CLAUDE.md and communityfinder/CLAUDE.md "No test fixtures"`,
  message: 'no Google Test fixtures: write a self-contained TEST(), not TEST_F or a testing::Test subclass',
  applies: (path) => /_test\.(cpp|cc)$/.test(path),
  view: 'code',
  pattern: /\bclass\s+\w+\s*:\s*public\s+(?:::)?testing::Test\b|\bstruct\s+\w+\s*:\s*(?:public\s+)?(?:::)?testing::Test\b|\bTEST_F\s*\(/,
});

const testCreatesStandardTables = lineRule({
  id: 'cpp-test-creates-standard-tables',
  source: `${KNOTTY_CLAUDE} "IMPORTANT - Test table setup" (tables and stored procedures are pre-created)`,
  message: 'tests do not create the standard tables or stored procedures; GlobalDatabaseTestSupport pre-creates them',
  applies: (path) => /_test\.(cpp|cc)$/.test(path),
  view: 'code',
  // DbOps::CreateTable is in the CLAUDE.md list "for standard tables" but a regex cannot tell a
  // standard table from a scratch one a test of the database layer makes, so it is not checked.
  pattern: /\b(?:MakePaymentTables|MakeSchedulingTables|MakeTestPeopleTable|StoredProcedures::CreateStoredProcedures\w*)\s*\(/,
});

const testUsesProductionDatabase = lineRule({
  id: 'cpp-test-uses-production-database',
  source: 'memory:gotcha_test_connects_to_production_db_name (green locally, red in GitLab CI\'s empty sidecar)',
  message: 'a test must only connect to the suite\'s own test database, never the app\'s real database name',
  applies: (path) => isCppSource(path) && isCppTestCode(path),
  view: 'noComments',
  pattern: /dbname=(?:knottyyoga|communityfinder)\b|\bMakeProductionDatabaseHelper\s*\(\s*"(?:knottyyoga|communityfinder)"/,
});

// ---------------------------------------------------------------------------------------------
// C++: layering
// ---------------------------------------------------------------------------------------------

const SQL_CALL = /\bRunSql\w*\s*\(|\bDbCrud::\w+/;
const SQL_TEXT = /\bSELECT\s+[\w*"(]|\bINSERT\s+INTO\b|\bDELETE\s+FROM\b|\bUPDATE\s+[\w."]+\s+SET\b/;

const sqlCallInBusinessLogic = lineRule({
  id: 'cpp-sql-call-in-business-logic',
  source: 'memory:feedback_no_sql_in_business_logic; knottyyoga/CLAUDE.md "Backend Layering Architecture" (business logic uses table helpers)',
  message: 'no CRUD SQL (RunSql*/DbCrud::) in business_logic/: go through a TableHelpers::X class',
  applies: (path) => isCppProductionCode(path) && inFolder(path, 'business_logic'),
  view: 'code',
  pattern: SQL_CALL,
});

const sqlTextInBusinessLogic = lineRule({
  id: 'cpp-sql-text-in-business-logic',
  source: 'memory:feedback_no_sql_in_business_logic (no SELECT/INSERT/UPDATE/DELETE in business_logic/)',
  message: 'SQL text in business_logic/: move the statement into a TableHelpers::X class',
  applies: (path) => isCppProductionCode(path) && inFolder(path, 'business_logic'),
  view: 'noComments',
  pattern: SQL_TEXT,
});

const sqlInEndpoints = lineRule({
  id: 'cpp-sql-in-endpoints',
  source: `${KNOTTY_CLAUDE} "Key Principles" 1 (endpoints are thin); communityfinder/CLAUDE.md "No SQL in endpoints"`,
  message: 'no SQL in endpoints/: delegate to business_logic, which uses a table helper',
  applies: (path) => isCppProductionCode(path) && inFolder(path, 'endpoints'),
  view: 'noComments',
  pattern: new RegExp(SQL_CALL.source + '|' + SQL_TEXT.source),
});

const mailInEndpoint = lineRule({
  id: 'cpp-mail-in-endpoint',
  source: `${KNOTTY_CLAUDE} "Backend Layering Architecture" (endpoints should NOT contain email sending) and Key Principle 5`,
  message: 'email sending belongs in business_logic (e.g. PaymentHelper), not in an endpoint',
  applies: (path) => isCppProductionCode(path) && inFolder(path, 'endpoints'),
  view: 'code',
  pattern: /\b(?:MakeMailHelper|SendMail|MailMessage)\b/,
});

const toJsonHelperInEndpoint: Rule = {
  id: 'cpp-tojson-helper-in-endpoint',
  source: `${KNOTTY_CLAUDE} "Key Principles" 4 (never put ToJson or ToKeyValueTable helpers in endpoint files)`,
  message: 'a ToJson/ToKeyValueTable helper is defined in an endpoint file; domain conversions live in business_logic/*_key_value_table',
  applies: (path) => isCppProductionCode(path) && inFolder(path, 'endpoints'),
  run(context) {
    const pattern = /^\s*(?:(?:static|inline|const)\s+)*(?!return\b|else\b|throw\b|co_return\b|delete\b)[A-Za-z_][\w:<>,]*[&*]?\s+(\w*(?:ToJson|ToKeyValueTable)\w*)\s*\(/;
    return scanLines(context.code, new RegExp(pattern.source, 'g')).map(({ line, match }) => ({
      line,
      message: `${match[1]} is defined in an endpoint file; move it to business_logic`,
    }));
  },
};

const LAYER_NAMES = ['endpoints', 'business_logic', 'sql_util', 'db_schema', 'util'];

// honuware's platform layer holds business_logic AND the web core (endpoints) together, so
// business_logic including endpoints/ inside components/platform/ is one layer, not a back-edge.
// foundation (components/foundation/) may include nothing but util/; services (util/secrets,
// util/mail) legitimately include sql_util/ and the config_secrets table (server_components/CLAUDE.md).
function layerOf(path: string): string | undefined {
  if (path.includes('components/platform/')) return undefined;
  if (path.includes('components/foundation/')) return 'foundation';
  return path.split('/').find((segment) => LAYER_NAMES.includes(segment));
}

const FORBIDDEN_INCLUDES: Record<string, RegExp> = {
  business_logic: /^endpoints\//,
  sql_util: /^(?:endpoints|business_logic)\//,
  db_schema: /^(?:endpoints|business_logic)\//,
  util: /^(?:endpoints|business_logic)\//,
  foundation: /^(?:endpoints|business_logic|sql_util|db_schema)\//,
};

const upwardInclude: Rule = {
  id: 'cpp-upward-include',
  source: `${KNOTTY_CLAUDE} "Backend Layering Architecture" and "Component layer order" (a layer includes only layers below it)`,
  message: 'an include that points up the layering (endpoints > business_logic > table helpers/sql_util > db_schema > util)',
  applies: (path) => isCppProductionCode(path) && layerOf(path) !== undefined,
  run(context) {
    const forbidden = FORBIDDEN_INCLUDES[layerOf(context.path) ?? ''];
    if (!forbidden) return [];
    const hits: Hit[] = [];
    for (const { line, match } of scanLines(context.noComments, /^\s*#\s*include\s*["<]([^">]+)[">]/)) {
      if (forbidden.test(match[1])) {
        hits.push({ line, message: `${layerOf(context.path)}/ includes ${match[1]}, which is a higher layer` });
      }
    }
    return hits;
  },
};

// ---------------------------------------------------------------------------------------------
// C++: email, HTTP, naming, anchors
// ---------------------------------------------------------------------------------------------

const emailBodyWithoutNormalizeCrLf: Rule = {
  id: 'cpp-email-body-without-normalizecrlf',
  source: `${KNOTTY_CLAUDE} "Email Body Generation" (wrap HTML bodies with NormalizeCrLf); server_components/CLAUDE.md "String / email formatting"`,
  message: 'a raw-string HTML template in a file that never calls NormalizeCrLf: mailio rejects bare \\n',
  applies: (path) => /\.(cpp|cc)$/.test(path) && isCppProductionCode(path),
  run(context) {
    if (/\bNormalizeCrLf\b/.test(context.code)) return [];
    const hits: Hit[] = [];
    const rawString = /R"(\w*)\(([\s\S]*?)\)\1"/g;
    let match: RegExpExecArray | null;
    while ((match = rawString.exec(context.noComments)) !== null) {
      // A whole document (<html>/<body>) is a mail body; a <div> fragment is composed into one elsewhere.
      if (/<(?:html|body)\b/i.test(match[2])) {
        hits.push({ line: lineOfOffset(context.noComments, match.index) });
      }
    }
    return hits;
  },
};

const httpRequestWithoutTimeout: Rule = {
  id: 'cpp-http-request-without-timeout',
  source: 'memory:gotcha_http_client_timeout (any outbound HTTP call sets HttpRequest::timeoutMilliseconds)',
  message: 'an HttpRequest is built in a file that never sets timeoutMilliseconds: a quiet host blocks the thread forever',
  applies: (path) => /\.(cpp|cc)$/.test(path) && isCppProductionCode(path),
  run(context) {
    if (/\btimeoutMilliseconds\b/.test(context.code)) return [];
    return scanLines(context.code, /\b(?:Http::)?HttpRequest\s+\w+\s*(?:;|=|\{)/).map(({ line }) => ({ line }));
  },
};

const endpointAnchorNotVolatile = lineRule({
  id: 'cpp-endpoint-anchor-not-volatile',
  source: 'communityfinder/CLAUDE.md "The volatile endpoint-anchor convention" (a plain unused pointer is stripped at -O2)',
  message: 'an AnchorFunc must be declared volatile or the optimizer removes it and every route 404s in Release',
  applies: cppAny,
  view: 'code',
  pattern: /\bAnchorFunc\s+(?!volatile\b)\w+\s*=/,
});

function wordsOfIdentifier(identifier: string): string[] {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
    .split('_');
}

const abbreviationKeyValue: Rule = {
  id: 'cpp-abbreviation-kv',
  source: `${KNOTTY_CLAUDE} "Naming Conventions" (payment_key_value_table, not payment_kv)`,
  message: 'spell it key_value / KeyValue, not kv',
  applies: cppAny,
  run(context) {
    const hits: Hit[] = [];
    const fileName = context.path.slice(context.path.lastIndexOf('/') + 1);
    if (wordsOfIdentifier(fileName.replace(/\.[^.]*$/, '')).includes('kv')) {
      hits.push({ line: 1, message: `file name '${fileName}' abbreviates key_value as kv` });
    }
    for (const { line, match } of scanLines(context.code, /[A-Za-z_][A-Za-z0-9_]*/)) {
      if (wordsOfIdentifier(match[0]).includes('kv')) {
        hits.push({ line, message: `identifier '${match[0]}' abbreviates key_value as kv` });
      }
    }
    return hits;
  },
};

// ---------------------------------------------------------------------------------------------
// CMake, .cmd
// ---------------------------------------------------------------------------------------------

function isListedInCmake(cmakeText: string, fileName: string): boolean {
  const escaped = fileName.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[\\s"'(/])${escaped}(?:$|[\\s"')])`, 'm').test(cmakeText);
}

function cmakeListingRule(id: string, source: string, message: string, applies: (path: string) => boolean): Rule {
  return {
    id,
    source,
    message,
    applies,
    run(context) {
      const slash = context.path.lastIndexOf('/');
      if (slash < 0) return [];
      const folder = context.path.slice(0, slash);
      const cmake = context.readRepoFile(folder + '/CMakeLists.txt');
      if (cmake === undefined || /\bGLOB\b/.test(cmake)) return [];
      const fileName = context.path.slice(slash + 1);
      return isListedInCmake(cmake, fileName) ? [] : [{ line: 1, message: `${fileName} is not listed in ${folder}/CMakeLists.txt` }];
    },
  };
}

const cmakeTestNotListed = cmakeListingRule(
  'cmake-test-file-not-listed',
  'memory:gotcha_test_file_missing_from_cmake (an unlisted *_test.cpp never runs and the suite stays green)',
  'a *_test.cpp that its folder\'s CMakeLists.txt does not list never compiles or runs',
  (path) => /_test\.(cpp|cc)$/.test(path),
);

const cmakeSourceNotListed = cmakeListingRule(
  'cmake-source-not-listed',
  `${KNOTTY_CLAUDE} "CMake Conventions" (always include header files in CMakeLists.txt); server_components/CLAUDE.md "CMake conventions"`,
  'a source or header its folder\'s CMakeLists.txt does not list',
  (path) => isCppSource(path) && !/_test\.(cpp|cc)$/.test(path),
);

const cmakeTestBagPrivate: Rule = {
  id: 'cmake-test-bag-private',
  source: 'memory:gotcha_test_file_missing_from_cmake ("Listed but PRIVATE is just as silent": the static test bag drops PRIVATE sources)',
  message: 'target_sources on the test bag must be PUBLIC; PRIVATE compiles the test and the linker then drops it',
  applies: (path) => /(^|\/)CMakeLists\.txt$/.test(path),
  run(context) {
    const hits: Hit[] = [];
    const pattern = /target_sources\(\s*(?:\$\{HONUWARE_TESTS_TARGET\}|honuware_tests|communityfinder_test_cases)\s+PRIVATE\b/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(context.raw)) !== null) hits.push({ line: lineOfOffset(context.raw, match.index) });
    return hits;
  },
};

const cmdErrorLevel: Rule = {
  id: 'cmd-if-errorlevel',
  source: 'memory:gotcha_cmd_gate_script_traps (`if errorlevel 1` misses ninja\'s -1); workstation_tools/CLAUDE.md',
  message: 'compare the exit code with `if not "%RC%"=="0"`; `if errorlevel N` means >= N and misses negative codes',
  applies: (path) => /\.(cmd|bat)$/i.test(path),
  run(context) {
    return scanLines(context.raw, /^\s*if\s+(?:not\s+)?errorlevel\s+\d/i).map(({ line }) => ({ line }));
  },
};

// ---------------------------------------------------------------------------------------------
// Studio text (D19.5.3)
// ---------------------------------------------------------------------------------------------

const STUDIO_TEXT_FILES = /\.(cpp|cc|h|hpp|ts|html|scss)$/;
const STUDIO_TEXT_TEST_CODE = /\.spec\.ts$|(^|\/)(e2e|testing|test)\/|_test(_util|_helper|_support)?\.(cpp|cc|h|hpp)$/;

function phraseToRegExp(phrase: string): RegExp {
  const escaped = phrase
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.+*?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s_-]?');
  return new RegExp(escaped, 'i');
}

export function makeStudioTextRule(phrases: string[]): Rule {
  const patterns = phrases.map((phrase) => ({ phrase, regex: phraseToRegExp(phrase) }));
  return {
    id: 'studio-text-in-code',
    source: 'plan D19.5.3 (no studio text in the code); memory:feedback_generic_platform (studio words come from data, never hard-coded)',
    message: 'studio text in code',
    applies: (path) => STUDIO_TEXT_FILES.test(path) && !STUDIO_TEXT_TEST_CODE.test(path),
    run(context) {
      const text = isCppSource(context.path) ? context.noComments : context.raw;
      const hits: Hit[] = [];
      text.split('\n').forEach((line, index) => {
        if (/^\s*(?:\/\/|\*|\/\*|<!--)/.test(line)) return;
        for (const { phrase, regex } of patterns) {
          if (regex.test(line)) hits.push({ line: index + 1, message: `studio phrase "${phrase}" in code; it belongs in seed data or a site setting` });
        }
      });
      return hits;
    },
  };
}

export function makeRules(studioPhrases: string[]): Rule[] {
  return [
    errorResponseServerError,
    jsonValueNonexistentApi,
    expectsValidationErrorAs422,
    ...mailSenderRules,
    boolComparedToTrueString,
    hardCodedPermissionOrRoleId,
    returnedLambdaRefCapture,
    windefMacroIdentifier,
    crowHttpMethodCase,
    putenvEmpty,
    testFixtures,
    testCreatesStandardTables,
    testUsesProductionDatabase,
    sqlCallInBusinessLogic,
    sqlTextInBusinessLogic,
    sqlInEndpoints,
    mailInEndpoint,
    toJsonHelperInEndpoint,
    upwardInclude,
    emailBodyWithoutNormalizeCrLf,
    httpRequestWithoutTimeout,
    endpointAnchorNotVolatile,
    abbreviationKeyValue,
    cmakeTestNotListed,
    cmakeSourceNotListed,
    cmakeTestBagPrivate,
    cmdErrorLevel,
    makeStudioTextRule(studioPhrases),
  ];
}
