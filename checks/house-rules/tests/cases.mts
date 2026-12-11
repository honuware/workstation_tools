// One planted example per rule: `bad` must fire on exactly the listed lines, `good` (the right
// form) must fire nothing at all. `quietIn` lists other paths where the bad text must NOT fire
// (the rule is scoped to certain folders or to production code).

export type RuleCase = {
  rule: string;
  path: string;
  bad: string;
  badLines: number[];
  good: string;
  // Files other than the one under test, keyed by repo-relative path (a neighbouring CMakeLists.txt).
  files?: Record<string, string>;
  // For the right form, when it differs from the bad one in more than the text.
  goodPath?: string;
  goodFiles?: Record<string, string>;
  quietIn?: string[];
};

export const cases: RuleCase[] = [
  {
    rule: 'cpp-error-response-server-error',
    path: 'src/endpoints/example.cpp',
    bad: ['Json::Value Handle() {', '  return ErrorResponse::ServerError("boom");', '}'].join('\n'),
    badLines: [2],
    good: ['// ErrorResponse::ServerError does not exist', 'Json::Value Handle() {', '  return ErrorResponse::InternalError("boom");', '}'].join('\n'),
  },
  {
    rule: 'cpp-json-value-nonexistent-api',
    path: 'src/endpoints/example.cpp',
    bad: ['auto a = value.GetInt64();', 'auto b = value["items"].ArraySize();', 'auto c = Json::Value::Object({});', 'Json::ValueArray items;'].join('\n'),
    badLines: [1, 2, 3, 4],
    good: ['auto a = value.Get<int64_t>();', 'auto b = value["items"].GetArray().size();', 'Json::JsonArray items;', 'Json::Value object(Json::JsonObject{{"k", 1}});'].join('\n'),
  },
  {
    rule: 'cpp-test-expects-422',
    path: 'src/endpoints/example_test.cpp',
    bad: 'EXPECT_EQ(resp.code, 422);',
    badLines: [1],
    good: 'EXPECT_EQ(resp.code, 400);\nEXPECT_EQ(rows.size(), 422u);',
    quietIn: ['src/endpoints/example.cpp'],
  },
  {
    rule: 'cpp-mail-load-sender-address-unqualified',
    path: 'src/business_logic/example.cpp',
    bad: 'auto sender = Mail::LoadSenderAddress(secrets, transaction);',
    badLines: [1],
    good: 'auto sender = ::Mail::LoadSenderAddress(secrets, transaction);',
  },
  {
    rule: 'cpp-bool-compared-to-true-string',
    path: 'src/business_logic/example.cpp',
    bad: ['product.isActive = (row["is_active"] == "true");', 'if (row["x"] != "false") {}'].join('\n'),
    badLines: [1, 2],
    good: 'product.isActive = StringToBool(row["is_active"]);\n// row["x"] == "true" in a comment is fine',
    quietIn: ['src/business_logic/example_test.cpp'],
  },
  {
    rule: 'cpp-hardcoded-permission-or-role-id',
    path: 'src/database_helper/example.cpp',
    bad: 'const int64_t kGoldMemberPermissionId = 3;  // "gold_member"',
    badLines: [1],
    good: 'const int64_t goldMemberPermissionId = PermissionIdByName(database, "gold_member");\nconst int64_t kPageSize = 25;',
  },
  {
    rule: 'cpp-returned-lambda-ref-capture',
    path: 'src/database_helper/example.cpp',
    bad: ['auto MakeAddRowLambda(std::string_view tableName) {', '  return [&](Transaction& transaction) { Add(tableName); };', '}'].join('\n'),
    badLines: [2],
    good: [
      'auto MakeAddRowLambda(std::string_view tableName) {',
      '  return [&transaction, databaseHelper, tableName](Transaction& t) { Add(tableName); };',
      '}',
      'int Immediate() { return [&] { return 1; }(); }',
    ].join('\n'),
  },
  {
    rule: 'cpp-windef-macro-identifier',
    path: 'src/business_logic/example.cpp',
    bad: ['SeriesRunOptions far;', 'int near = 0;', 'enum Direction { IN, OUT };', 'bool small = true;', 'int DELETE = 1;'].join('\n'),
    badLines: [1, 2, 3, 4, 5],
    good: [
      'SeriesRunOptions distant;',
      '// the far end, near the door, a small IN OUT DELETE comment',
      'const char* text = "far away, near, small, delete";',
      'std::string interface_name;',
      '#define OUT',
      'auto method = crow::HTTPMethod::Delete;',
    ].join('\n'),
  },
  {
    rule: 'cpp-crow-httpmethod-case',
    path: 'src/endpoints/example.cpp',
    bad: ['CROW_ROUTE(app, "/x").methods(crow::HTTPMethod::POST)', '  .methods(crow::HTTPMethod::DELETE);', 'auto m = crow::HTTPMethod::get;'].join('\n'),
    badLines: [1, 2, 3],
    good: ['CROW_ROUTE(app, "/x").methods(crow::HTTPMethod::Post)', '  .methods(crow::HTTPMethod::Delete, crow::HTTPMethod::Options);'].join('\n'),
  },
  {
    rule: 'cpp-putenv-empty-value',
    path: 'src/util/example_test.cpp',
    bad: ['_putenv_s(name, "");', 'setenv(name, "", 1);'].join('\n'),
    badLines: [1, 2],
    good: [
      '_putenv_s(name, value);',
      'setenv(name, "x", 1);',
      '// _putenv_s(name, "") in a comment',
      '#ifdef _WIN32',
      '  _putenv_s(name, "");  // the Windows way to unset',
      '#else',
      '  unsetenv(name);',
      '#endif',
    ].join('\n'),
  },
  {
    rule: 'cpp-test-fixture',
    path: 'src/business_logic/example_test.cpp',
    bad: ['class PaymentFixture : public ::testing::Test {', '};', 'TEST_F(PaymentFixture, Pays) {}'].join('\n'),
    badLines: [1, 3],
    good: 'TEST(PaymentTest, Pays) {\n  TestDatabaseUtil testDb;\n}',
    quietIn: ['src/business_logic/example.cpp'],
  },
  {
    rule: 'cpp-test-creates-standard-tables',
    path: 'src/business_logic/example_test.cpp',
    bad: ['MakePaymentTables(databaseHelper);', 'StoredProcedures::CreateStoredProceduresForPeople(transaction);'].join('\n'),
    badLines: [1, 2],
    good: 'TEST(MyTest, Basic) {\n  TestDatabaseUtil testDb;\n  DbOps::CreateTable(transaction, scratchTable);\n}',
    quietIn: ['src/business_logic/example.cpp'],
  },
  {
    rule: 'cpp-test-uses-production-database',
    path: 'src/business_logic/example_test.cpp',
    bad: ['auto connection = Connect("host=localhost dbname=knottyyoga user=docker");', 'auto helper = MakeProductionDatabaseHelper("knottyyoga");'].join('\n'),
    badLines: [1, 2],
    good: 'auto connection = Connect("host=localhost dbname=test_knottyyoga_linux user=docker");\nauto helper = MakeProductionDatabaseHelper(kTestDatabase);',
  },
  {
    rule: 'cpp-sql-call-in-business-logic',
    path: 'src/business_logic/auth/example.cpp',
    bad: ['transaction.RunSqlStatementReturnRows(kSql, {});', 'DbCrud::AddRowToTable(transaction, "people", row);'].join('\n'),
    badLines: [1, 2],
    good: 'TableHelpers::People people(databaseHelper);\nauto row = people.LookupByEmail(transaction, email);',
    quietIn: ['src/business_logic/auth/example_test.cpp', 'src/sql_util/table_helpers/people.cpp'],
  },
  {
    rule: 'cpp-sql-text-in-business-logic',
    path: 'src/business_logic/migration/example.cpp',
    bad: ['constexpr auto kSql = "SELECT id FROM people WHERE x = $1";', 'constexpr auto kInsert = "INSERT INTO people (a) VALUES ($1)";'].join('\n'),
    badLines: [1, 2],
    good: ['// SELECT id FROM people is explained here', 'std::string label = "Select a time that suits you";', 'std::string note = "update the settings";'].join('\n'),
    quietIn: ['src/sql_util/table_helpers/people.cpp'],
  },
  {
    rule: 'cpp-sql-in-endpoints',
    path: 'src/endpoints/example.cpp',
    bad: ['auto rows = DbCrud::GetRows(transaction, "people");', 'auto sql = "DELETE FROM people";'].join('\n'),
    badLines: [1, 2],
    good: 'Payment::PaymentHelper helper(db, square, secrets, mail);\nauto result = helper.PayWithCard(transaction, request);',
    quietIn: ['src/endpoints/example_test.cpp'],
  },
  {
    rule: 'cpp-mail-in-endpoint',
    path: 'src/endpoints/example.cpp',
    bad: 'auto mail = MakeMailHelper(transaction, secrets);\nmail->SendMail(message);',
    badLines: [1, 2],
    good: 'auto result = helper.PayWithCard(transaction, request);',
    quietIn: ['src/business_logic/payment/payment_helper.cpp'],
  },
  {
    rule: 'cpp-tojson-helper-in-endpoint',
    path: 'src/endpoints/example.cpp',
    bad: ['static Json::Value PaymentToJson(const PaymentInfo& payment) {', '  return {};', '}'].join('\n'),
    badLines: [1],
    good: [
      'Json::Value HandleGet() {',
      '  auto json = FooToJson(x);',
      '  return SqlUtil::KeyValueTableToJson(Payment::PaymentInfoToKeyValueTable(result.payment));',
      '}',
    ].join('\n'),
    quietIn: ['src/business_logic/payment/payment_key_value_table.cpp'],
  },
  {
    rule: 'cpp-upward-include',
    path: 'src/business_logic/auth/example.cpp',
    bad: '#include "endpoints/web_app.h"',
    badLines: [1],
    good: '#include "sql_util/table_helpers/people.h"\n// #include "endpoints/web_app.h"',
    quietIn: ['src/endpoints/example.cpp', 'src/business_logic/auth/example_test.cpp'],
  },
  {
    rule: 'cpp-upward-include',
    path: 'components/foundation/util/example.cpp',
    bad: '#include "business_logic/auth/person.h"\n#include "sql_util/table_helpers/people.h"',
    badLines: [1, 2],
    good: '#include "util/types.h"\n#include <string>',
  },
  {
    rule: 'cpp-email-body-without-normalizecrlf',
    path: 'src/business_logic/auth/example_mail.cpp',
    bad: ['constexpr std::string_view kMail = R"HTML(<html>', '<body>{name}</body></html>)HTML";', 'std::string Body() { return FormatString(kMail, p); }'].join('\n'),
    badLines: [1],
    good: ['constexpr std::string_view kMail = R"HTML(<html>', '<body>{name}</body></html>)HTML";', 'std::string Body() { return NormalizeCrLf(FormatString(kMail, p)); }'].join('\n'),
  },
  {
    rule: 'cpp-http-request-without-timeout',
    path: 'src/business_logic/example.cpp',
    bad: 'Http::HttpRequest request;\nrequest.url = url;',
    badLines: [1],
    good: 'Http::HttpRequest request;\nrequest.timeoutMilliseconds = kFetchTimeoutMilliseconds;\nvoid Send(const Http::HttpRequest& other);',
  },
  {
    rule: 'cpp-endpoint-anchor-not-volatile',
    path: 'src/endpoints/web_app.cpp',
    bad: 'static AnchorFunc anchor = nullptr;',
    badLines: [1],
    good: 'using AnchorFunc = void (*)();\nstatic AnchorFunc volatile anchor = nullptr;',
  },
  {
    rule: 'cpp-abbreviation-kv',
    path: 'src/business_logic/payment/example.cpp',
    bad: 'KeyValueTable paymentKv;\nauto x = PaymentInfoToKV(info);',
    badLines: [1, 2],
    good: 'KeyValueTable paymentTable;\n// kv in a comment\nauto text = "kv in a string";\nint kvm = 0;',
  },
  {
    rule: 'cpp-abbreviation-kv',
    path: 'src/business_logic/payment/payment_kv.h',
    bad: '#pragma once',
    badLines: [1],
    good: '#pragma once',
    goodPath: 'src/business_logic/payment/payment_key_value_table.h',
  },
  {
    rule: 'cmake-test-file-not-listed',
    path: 'src/widgets/foo_test.cpp',
    bad: 'TEST(Foo, Bar) {}',
    badLines: [1],
    good: 'TEST(Foo, Bar) {}',
    files: { 'src/widgets/CMakeLists.txt': 'target_sources(tests PUBLIC\n  foo.cpp\n  other_test.cpp\n)\n' },
    goodFiles: { 'src/widgets/CMakeLists.txt': 'target_sources(tests PUBLIC\n  foo.cpp\n  foo_test.cpp\n)\n' },
  },
  {
    rule: 'cmake-source-not-listed',
    path: 'src/widgets/foo.h',
    bad: '#pragma once',
    badLines: [1],
    good: '#pragma once',
    files: { 'src/widgets/CMakeLists.txt': 'target_sources(core PRIVATE\n  foo.cpp\n)\n' },
    goodFiles: { 'src/widgets/CMakeLists.txt': 'target_sources(core PRIVATE\n  foo.h\n  foo.cpp\n)\n' },
  },
  {
    rule: 'cmake-test-bag-private',
    path: 'src/CMakeLists.txt',
    bad: 'add_subdirectory(x)\ntarget_sources(${HONUWARE_TESTS_TARGET}\n  PRIVATE\n  a_test.cpp\n)\n',
    badLines: [2],
    good: 'target_sources(${HONUWARE_TESTS_TARGET}\n  PUBLIC\n  a_test.cpp\n)\ntarget_sources(knotty_yoga_core PRIVATE x.cpp)\n',
  },
  {
    rule: 'cmd-if-errorlevel',
    path: 'scripts/gate.cmd',
    bad: 'cmake --build .\nif errorlevel 1 exit /b 2\nif not errorlevel 1 echo ok\n',
    badLines: [2, 3],
    good: 'cmake --build .\nset RC=%ERRORLEVEL%\nif not "%RC%"=="0" exit /b 2\n',
  },
  {
    rule: 'studio-text-in-code',
    path: 'ui/src/app/home/home.component.html',
    bad: '<h1>Welcome to Knotty Yoga</h1>\n<p>Visit us at 2545 152nd Ave NE</p>',
    badLines: [1, 2],
    good: '<h1>{{ studioName }}</h1>\n<!-- Knotty Yoga in a comment -->',
    quietIn: ['ui/src/app/home/home.component.spec.ts', 'src/business_logic/example_test.cpp', 'ui/e2e/home.ts'],
  },
  {
    rule: 'studio-text-in-code',
    path: 'src/business_logic/example.cpp',
    bad: 'std::string name = "knottyyoga";',
    badLines: [1],
    good: '// the knottyyoga studio, in a comment\nstd::string name = studio.name;',
  },
];
