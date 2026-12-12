import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import textmate from 'vscode-textmate';
import oniguruma from 'vscode-oniguruma';
import analyzer from '../src/analyzer.js';
import semanticTokens from '../src/semantic-tokens.js';

const { Registry, INITIAL } = textmate;
const { createOnigScanner, createOnigString, loadWASM } = oniguruma;
const {
  analyzeCfi,
  inspectRawLineEndings,
  findDisabledNetworkRanges,
  findConnectorMarkerRanges,
  findVariableSectionLabels,
  findVariableSectionTagRanges,
  findFbdCoordinateRanges,
  findFbdRecordBoundaryRanges,
  findStructuralTagRanges,
  findNetworkBodyTagRanges,
  findNetworkHeightRanges,
  maskCommentsAndStrings
} = analyzer;
const {
  FUNCTION_SEMANTIC_TOKEN_TYPE,
  FUNCTION_BLOCK_DOCUMENT_SELECTOR,
  buildFunctionBlockOutputSemanticTokens,
  pushFunctionBlockOutputSemanticTokens
} = semanticTokens;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = async (path) => JSON.parse(await readFile(resolve(root, path), 'utf8'));

const manifest = await readJson('package.json');
const language = await readJson('language-configuration.json');
const grammar = await readJson('syntaxes/cap1131-cfi.tmLanguage.json');

assert.equal(manifest.contributes.languages[0].id, 'cap1131-cfi');
assert.deepEqual(manifest.contributes.languages[0].extensions, ['.cfi']);
assert.equal(manifest.contributes.grammars[0].scopeName, 'source.cap1131-cfi');
assert.equal(grammar.scopeName, 'source.cap1131-cfi');
assert.ok(language.comments.blockComment.includes('(*'));
assert.equal(manifest.contributes.configurationDefaults['[cap1131-cfi]']['editor.semanticHighlighting.enabled'], true);
assert.equal(manifest.contributes.configurationDefaults['[cap1131-cfi]']['files.encoding'], 'iso88591');
assert.equal(manifest.contributes.configurationDefaults['[cap1131-cfi]']['files.autoGuessEncoding'], false);
assert.equal(FUNCTION_SEMANTIC_TOKEN_TYPE, 'function', 'use VS Code’s built-in function token and its standard TextMate fallback');
assert.equal(manifest.contributes.semanticTokenScopes, undefined, 'built-in function tokens need no custom scope mapping');
assert.equal(manifest.contributes.semanticTokenTypes, undefined, 'built-in function tokens need no custom token declaration');
assert.ok(FUNCTION_BLOCK_DOCUMENT_SELECTOR.some((filter) => filter.language === 'cap1131-cfi'));
assert.ok(FUNCTION_BLOCK_DOCUMENT_SELECTOR.some((filter) => filter.pattern === '**/*.cfi'), 'the provider also matches workspace-associated ST language IDs');

const wasmFile = await readFile(resolve(root, 'node_modules/vscode-oniguruma/release/onig.wasm'));
await loadWASM(wasmFile.buffer.slice(wasmFile.byteOffset, wasmFile.byteOffset + wasmFile.byteLength));

const registry = new Registry({
  onigLib: Promise.resolve({ createOnigScanner, createOnigString }),
  loadGrammar: async (scopeName) => scopeName === grammar.scopeName ? grammar : null
});
const tokenizer = await registry.loadGrammar(grammar.scopeName);
assert.ok(tokenizer, 'TextMate should load the CAP1131 CFI grammar');

const fixtures = new Map();
const fixtureText = new Map();
const fixtureDirectory = resolve(root, 'test/fixtures');
const fixtureFiles = (await readdir(fixtureDirectory)).filter((filename) => filename.endsWith('.cfi')).sort();
for (const filename of fixtureFiles) {
  const content = await readFile(resolve(fixtureDirectory, filename), 'utf8');
  fixtureText.set(filename, content);
  analyzeCfi(content);
  const lines = content.split(/\r?\n/);
  let ruleStack = INITIAL;
  const tokensByLine = [];
  for (const line of lines) {
    const result = tokenizer.tokenizeLine(line, ruleStack);
    tokensByLine.push(result.tokens);
    ruleStack = result.ruleStack;
  }
  fixtures.set(filename, { lines, tokensByLine });
}

for (const key of ['comments', 'strings', 'body-blocks', 'pou-declarations', 'fbd-records', 'pool-and-config-markers', 'sfc-elements', 'sfc-step-block', 'sfc-transition-block', 'sfc-action-block']) {
  assert.ok(grammar.repository[key], `missing grammar repository entry: ${key}`);
}

function assertToken(filename, text, expectedScope, lineHint = text) {
  const fixture = fixtures.get(filename);
  const lineIndex = fixture.lines.findIndex((line) => line.includes(lineHint));
  assert.notEqual(lineIndex, -1, `${filename}: expected fixture text ${JSON.stringify(text)}`);
  const line = fixture.lines[lineIndex];
  const start = line.indexOf(text, line.indexOf('(') + 1) >= 0
    ? line.indexOf(text, line.indexOf('(') + 1)
    : line.indexOf(text);
  const token = fixture.tokensByLine[lineIndex].find((entry) => entry.startIndex <= start && start < entry.endIndex);
  assert.ok(token, `${filename}: no token at ${JSON.stringify(text)}`);
  assert.ok(
    token.scopes.includes(expectedScope),
    `${filename}: ${JSON.stringify(text)} expected ${expectedScope}, received ${token.scopes.join(' ')}`
  );
}

function assertScopeAt(filename, lineHint, needle, offset, expectedScope) {
  const fixture = fixtures.get(filename);
  const lineIndex = fixture.lines.findIndex((line) => line.includes(lineHint));
  assert.notEqual(lineIndex, -1, `${filename}: expected fixture line ${JSON.stringify(lineHint)}`);
  const start = fixture.lines[lineIndex].indexOf(needle) + offset;
  const token = fixture.tokensByLine[lineIndex].find((entry) => entry.startIndex <= start && start < entry.endIndex);
  assert.ok(token, `${filename}: no token at offset ${start}`);
  assert.ok(
    token.scopes.includes(expectedScope),
    `${filename}: ${JSON.stringify(needle)} at offset ${offset} expected ${expectedScope}, received ${token.scopes.join(' ')}`
  );
  return token.scopes;
}

assertToken('structured-text.cfi', 'FUNCTION', 'keyword.declaration.cap1131-cfi');
assertToken('structured-text.cfi', 'BOOL', 'support.type.cap1131-cfi');
assertToken('structured-text.cfi', 'callTimer', 'entity.name.function.cap1131-cfi', 'callTimer(IN := TRUE');
assertToken('structured-text.cfi', 'BmsReceiver', 'entity.name.function.cap1131-cfi', 'BmsReceiver(v_BmsStatusInfo := c_externalDirection)');
assertToken('structured-text.cfi', 'IN', 'variable.parameter.st.cap1131-cfi', 'callTimer(IN := TRUE');
assertToken('structured-text.cfi', 'PT', 'variable.parameter.st.cap1131-cfi', 'callTimer(IN := TRUE');
const stParameterScopes = assertScopeAt(
  'structured-text.cfi',
  'BmsReceiver(v_BmsStatusInfo := c_externalDirection)',
  'v_BmsStatusInfo',
  0,
  'variable.parameter.st.cap1131-cfi'
);
const fbdParameterScopes = assertScopeAt(
  'fbd.cfi',
  'B(B_FB,NB_DoorControlCommon',
  '?Bx_activated',
  2,
  'variable.parameter.input.fbd.cap1131-cfi'
);
const parameterScopes = [
  stParameterScopes.find((scope) => scope.startsWith('variable.parameter.')),
  fbdParameterScopes.find((scope) => scope.startsWith('variable.parameter.'))
];
assert.ok(
  parameterScopes.every((scope) => scope && scope.startsWith('variable.parameter.')),
  'ST call parameters use the same variable.parameter scope family as FBD parameters'
);
const assignedScopes = assertScopeAt(
  'structured-text.cfi',
  'GE00_CalculateMovementDirection := 0',
  'GE00_CalculateMovementDirection',
  0,
  'variable.other.cap1131-cfi'
);
assert.ok(!assignedScopes.includes('variable.parameter.st.cap1131-cfi'), 'plain assignment targets are not call parameters');
assertToken('structured-text.cfi', 'GroupPath', 'support.type.property-name.cap1131-cfi', '{GroupPath=');
assertToken('structured-text.cfi', 'POUs.Test', 'string.unquoted.metadata-value.cap1131-cfi', '{GroupPath=');
assertToken('structured-text.cfi', 'UserVersion', 'support.type.property-name.cap1131-cfi', '{UserVersion=');
assertToken('structured-text.cfi', 'DevOps #1018', 'string.unquoted.metadata-value.cap1131-cfi', '{UserVersion=');
assertToken('structured-text.cfi', '=', 'keyword.operator.assignment.cap1131-cfi', '{GroupPath=');
assertToken('structured-text.cfi', 'SaveVersion', 'support.type.property-name.cap1131-cfi', 'SaveVersion=2');
assertToken('structured-text.cfi', '=', 'keyword.operator.assignment.cap1131-cfi', 'SaveVersion=2');
assertToken('structured-text.cfi', 'VAR', 'storage.type.section.cap1131-cfi', 'VAR CONSTANT');
assertToken('structured-text.cfi', 'CONSTANT', 'storage.type.section.cap1131-cfi', 'VAR CONSTANT');
assertToken('structured-text.cfi', 'CONSTANT', 'storage.type.section.cap1131-cfi', 'VAR_EXTERNAL CONSTANT');
assertToken('structured-text.cfi', 'VAR_CONSTANT', 'storage.type.section.cap1131-cfi');
assertScopeAt('structured-text.cfi', '{GroupPath=POUs.Test}', '{GroupPath=POUs.Test}', 0, 'comment.block.punctuation.definition.metadata.begin.cap1131-cfi');
assertScopeAt('structured-text.cfi', '{GroupPath=POUs.Test}', '{GroupPath=POUs.Test}', '{GroupPath=POUs.Test}'.length - 1, 'comment.block.punctuation.definition.metadata.end.cap1131-cfi');
assertToken('fbd.cfi', 'F', 'support.type.fbd-record.cap1131-cfi', 'B(B_F,@AND-2');
assertToken('fbd.cfi', '@AND-2', 'entity.name.function.cap1131-cfi', 'B(B_F,@AND-2');
assertToken('fbd.cfi', 'min-2', 'entity.name.function.cap1131-cfi', 'B(B_F,min-2');
assertToken('fbd.cfi', '@MUL-4', 'entity.name.function.cap1131-cfi', 'B(B_F,@MUL-4');
assertScopeAt('fbd.cfi', 'B(B_F,@AND-2', 'B_F', 2, 'support.type.fbd-record.cap1131-cfi');
assertToken('fbd.cfi', 'VARIN', 'support.type.fbd-record.cap1131-cfi', 'B(B_VARIN');
assertToken('fbd.cfi', 'NB_DoorControlCommon', 'entity.name.function.cap1131-cfi', 'B(B_FB,NB_DoorControlCommon');
assertToken('fbd.cfi', 'GC01_CabManager', 'entity.name.function.cap1131-cfi', 'B(B_FB,GC01_CabManager');
assertToken('fbd.cfi', 'FB', 'support.type.fbd-record.cap1131-cfi', 'B(B_FB,NB_DoorControlCommon');
assertToken('fbd.cfi', 'anySimple', 'support.type.cap1131-cfi', 'B(B_F,min-2,,13,1,20,5');
assert.deepEqual(
  assertScopeAt('fbd.cfi', 'B(B_F,min-2,,12,2,17,5', 'min-2', 0, 'entity.name.function.cap1131-cfi'),
  assertScopeAt('fbd.cfi', 'B(B_F,@MUL-4', '@MUL-4', 0, 'entity.name.function.cap1131-cfi'),
  'FBD function names with and without @ must receive identical scopes'
);
assert.deepEqual(
  assertScopeAt('fbd.cfi', 'B(B_F,min-2,,12,2,17,5', 'min-2', 0, 'entity.name.function.cap1131-cfi'),
  assertScopeAt('fbd.cfi', 'B(B_FB,GC01_CabManager', 'GC01_CabManager', 0, 'entity.name.function.cap1131-cfi'),
  'FBD function and function-block type names must receive identical scopes'
);
assertToken('fbd.cfi', 'END_FUNCTION_BLOCK', 'keyword.control.section.cap1131-cfi');
assertToken('fbd.cfi', 'ready$nwhen all conditions pass', 'comment.block.fbd-comment-text.cap1131-cfi', 'B(B_COMMENT');
assertToken('fbd.cfi', 'ordinary string stays a string', 'string.quoted.single.cap1131-cfi');
assertToken('fbd.cfi', 'x_activated', 'variable.parameter.input.fbd.cap1131-cfi', 'B(B_FB,NB_DoorControlCommon');
assertToken('fbd.cfi', 'v_feedback', 'variable.parameter.output.fbd.cap1131-cfi', 'B(B_FB,NB_DoorControlCommon');
assertScopeAt('fbd.cfi', 'B(B_FB,NB_DoorControlCommon', '?Bx_activated', 0, 'punctuation.separator.fbd-parameter.cap1131-cfi');
assertScopeAt('fbd.cfi', 'B(B_FB,NB_DoorControlCommon', '?Bx_activated', 1, 'storage.modifier.fbd-parameter-direction.cap1131-cfi');
assertScopeAt('fbd.cfi', 'B(B_FB,NB_DoorControlCommon', '?Bx_activated', 2, 'variable.parameter.input.fbd.cap1131-cfi');
assertScopeAt('fbd.cfi', 'B(B_F,@AND-2', '?D?D?C', 0, 'punctuation.separator.fbd-connector-marker.cap1131-cfi');
assertScopeAt('fbd.cfi', 'B(B_F,@AND-2', '?D?D?C', 4, 'punctuation.separator.fbd-connector-marker.cap1131-cfi');
assertToken('fbd.cfi', '$n', 'comment.block.fbd-comment-text.cap1131-cfi', 'B(B_COMMENT');
assertToken('config.cfi', 'BEGIN_OBJECT', 'keyword.control.section.cap1131-cfi');
assertToken('project.cfi', '[Param]', 'meta.section.project-settings.cap1131-cfi');
assertToken('project.cfi', 'BASE', 'support.type.property-name.cap1131-cfi');
assertToken('task.cfi', 'CONFIGURATION', 'keyword.declaration.cap1131-cfi');
assertToken('task.cfi', 'TASK', 'keyword.declaration.cap1131-cfi');
assertToken('sfc.cfi', 'INITIAL_STEP', 'keyword.control.step.cap1131-cfi');
assertToken('sfc.cfi', 'Idle', 'entity.name.label.sfc-step.cap1131-cfi');
assertToken('sfc.cfi', 'TRANSITION', 'keyword.control.transition.cap1131-cfi');
assertToken('sfc.cfi', 'StartOpening', 'entity.name.label.sfc-transition.cap1131-cfi');
assertToken('sfc.cfi', 'PRIORITY', 'keyword.other.priority.cap1131-cfi');
assertToken('sfc.cfi', 'ACTION', 'keyword.control.action.cap1131-cfi');
assertToken('sfc.cfi', 'OpenValve(N)', 'meta.sfc.action-association.cap1131-cfi');
assertToken('sfc.cfi', 'N', 'storage.modifier.action-qualifier.cap1131-cfi', 'OpenValve(N)');
assertToken('sfc.cfi', 'L', 'storage.modifier.action-qualifier.cap1131-cfi', 'KeepValveOpen(L,T#10s,DN1)');
assertToken('sfc.cfi', 'R', 'storage.modifier.action-qualifier.cap1131-cfi', 'ResetValve(R)');
assertToken('sfc.cfi', 'S', 'storage.modifier.action-qualifier.cap1131-cfi', 'SetValve(S)');
assertToken('sfc.cfi', 'P', 'storage.modifier.action-qualifier.cap1131-cfi', 'PulseValve(P)');
assertToken('sfc.cfi', 'P1', 'storage.modifier.action-qualifier.cap1131-cfi', 'PulseRising(P1)');
assertToken('sfc.cfi', 'P0', 'storage.modifier.action-qualifier.cap1131-cfi', 'PulseFalling(P0)');
assertToken('sfc.cfi', 'D', 'storage.modifier.action-qualifier.cap1131-cfi', 'DelayValve(D,T#2s)');
assertToken('sfc.cfi', 'SD', 'storage.modifier.action-qualifier.cap1131-cfi', 'StoredDelayValve(SD,T#3s)');
assertToken('sfc.cfi', 'DS', 'storage.modifier.action-qualifier.cap1131-cfi', 'DelayedStoredValve(DS,T#4s)');
assertToken('sfc.cfi', 'SL', 'storage.modifier.action-qualifier.cap1131-cfi', 'StoredLimitedValve(SL,T#5s)');
assertToken('sfc.cfi', 'T#10s', 'constant.numeric.time.cap1131-cfi');
assertToken('sfc.cfi', 'LD', 'support.function.instruction-list.cap1131-cfi');

const variableAnalysis = analyzeCfi(`FUNCTION_BLOCK LocalPOU
VAR_INPUT
    declaredInput: BOOL;
END_VAR
VAR_EXTERNAL
    externalRef: BOOL;
END_VAR
VAR
    localBlock: TON;
    dwAddress: UDINT;
END_VAR
ST_BODY
declaredInput := missingName;
dwAddress := 16#C0A80196;
externalRef := localBlock.Q;
localBlock(IN := declaredInput, PT := T#1s);
CallAFunction(missingArgument := declaredInput);
memberRoot.member := declaredInput;
(* hiddenCommentName *)
s := 'hiddenStringName';
END_ST_BODY
END_FUNCTION_BLOCK`);
const unresolvedNames = new Set(variableAnalysis.undeclared.map((entry) => entry.name));
assert.deepEqual([...unresolvedNames].sort(), ['memberRoot', 'missingName', 's']);
assert.ok(variableAnalysis.declarations.includes('externalref'), 'VAR_EXTERNAL names count as POU declarations');

const fbdAnalysis = analyzeCfi(`FUNCTION_BLOCK FbdPOU
VAR_OUTPUT
    result: BOOL;
END_VAR
VAR
    timer: TON;
END_VAR
FBD_BODY
    B(B_VARIN,,missingInput,1,1,2,2,);
    B(B_VAROUT,,result,3,1,4,2,);
    B(B_FB,TON,timer,1,1,2,2,);
    B(B_FB,TON,missingTimer,4,1,5,2,);
END_FBD_BODY
END_FUNCTION_BLOCK`);
assert.deepEqual(fbdAnalysis.undeclared.map((entry) => entry.name), ['missingInput', 'missingTimer']);

const disabledNetworkAnalysis = analyzeCfi(`FUNCTION_BLOCK DisabledFbdPOU
FBD_BODY
    NET_WORK
        NETWORK_DISABLED:=TRUE;
        NETWORK_BODY
            B(B_VARIN,,mustNotReport,1,1,2,2,);
        END_NETWORK_BODY
    END_NET_WORK
    NET_WORK
        NETWORK_BODY
            B(B_VARIN,,mustReport,1,1,2,2,);
        END_NETWORK_BODY
    END_NET_WORK
END_FBD_BODY
END_FUNCTION_BLOCK`);
assert.deepEqual(disabledNetworkAnalysis.undeclared.map((entry) => entry.name), ['mustReport']);
const disabledRangeSource = `NET_WORK
    NETWORK_DISABLED:=TRUE;
    NETWORK_BODY
        B(B_VARIN,,oldSignal,1,1,2,2,);
    END_NETWORK_BODY
END_NET_WORK
NET_WORK
    (* NETWORK_DISABLED:=TRUE; *)
    NETWORK_BODY
        B(B_VARIN,,activeSignal,1,1,2,2,);
    END_NETWORK_BODY
END_NET_WORK`;
const disabledRanges = findDisabledNetworkRanges(maskCommentsAndStrings(disabledRangeSource));
assert.equal(disabledRanges.length, 1);
assert.equal(disabledRangeSource.slice(disabledRanges[0].start, disabledRanges[0].end).includes('oldSignal'), true);

const connectorSource = 'B(B_FB,Example,instance,1,1,2,2,,?Bx_input?Aoutput); B(B_F,@NE,,1,1,2,2,,?D?D?C); (* ?X *)';
const connectorRanges = findConnectorMarkerRanges(maskCommentsAndStrings(connectorSource));
assert.deepEqual(connectorRanges.map((range) => connectorSource.slice(range.start, range.end)), ['?B', '?A', '?D', '?D', '?C']);

const coordinateSource = 'B(B_VARIN,,0.001,18,4,20,6,); B(B_FB,Timer,tmr,2,3,4,5,,?Bx_input);';
const coordinateRanges = findFbdCoordinateRanges(maskCommentsAndStrings(coordinateSource));
assert.deepEqual(coordinateRanges.map((range) => coordinateSource.slice(range.start, range.end)), [
  '18,4,20,6,', '2,3,4,5'
]);
const fbdBoundaryRanges = findFbdRecordBoundaryRanges(maskCommentsAndStrings(coordinateSource));
assert.deepEqual(fbdBoundaryRanges.slice(0, 3).map((range) => coordinateSource.slice(range.start, range.end)), [
  'B(', 'B_', ');'
]);
const structuralTagsSource = 'NET_WORK\nEND_NET_WORK\nFBD_BODY\nEND_FBD_BODY\nST_BODY\nEND_ST_BODY\nEND_VAR\nEND_FUNCTION_BLOCK';
assert.deepEqual(findStructuralTagRanges(maskCommentsAndStrings(structuralTagsSource)).map((range) => structuralTagsSource.slice(range.start, range.end)), [
  'NET_WORK', 'END_NET_WORK',
  'FBD_BODY', 'END_FBD_BODY',
  'ST_BODY', 'END_ST_BODY',
  'END_FUNCTION_BLOCK'
]);
const variableSectionTagsSource = `VAR_INPUT\nEND_VAR\nVAR CONSTANT\nEND_VAR\nVAR\nCONSTANT\nEND_VAR\n(* VAR\nEND_VAR *)`;
assert.deepEqual(findVariableSectionTagRanges(maskCommentsAndStrings(variableSectionTagsSource)).map((range) => variableSectionTagsSource.slice(range.start, range.end)), [
  'VAR_INPUT', 'END_VAR', 'VAR', 'CONSTANT', 'END_VAR', 'VAR', 'CONSTANT', 'END_VAR'
]);
const networkTagsSource = 'NETWORK_BODY\nEND_NETWORK_BODY\n(* NETWORK_BODY *)';
assert.deepEqual(findNetworkBodyTagRanges(maskCommentsAndStrings(networkTagsSource)).map((range) => networkTagsSource.slice(range.start, range.end)), [
  'NETWORK_BODY', 'END_NETWORK_BODY'
]);
const networkHeightSource = 'NETWORK_HEIGHT:=9; (* NETWORK_HEIGHT:=99; *)';
assert.deepEqual(findNetworkHeightRanges(maskCommentsAndStrings(networkHeightSource)).map((range) => networkHeightSource.slice(range.start, range.end)), [
  'NETWORK_HEIGHT:=9;'
]);

const sfcAnalysis = analyzeCfi(fixtureText.get('sfc.cfi'));
assert.deepEqual(sfcAnalysis.undeclared, [], 'SFC steps, transitions, action names, qualifiers and local variables are recognized');

const fbOutputSource = `FUNCTION_BLOCK MemberAccessExample
VAR
    timer: TON;
    dut: ExampleDut;
    outputValue: BOOL;
END_VAR
ST_BODY
    timer(IN := TRUE);
    outputValue := timer.Q;
    outputValue := dut.Q;
    (* timer.HiddenOutput := TRUE; *)
END_ST_BODY
END_FUNCTION_BLOCK`;
const fbOutputAnalysis = analyzeCfi(fbOutputSource);
assert.deepEqual(fbOutputAnalysis.functionBlockOutputAccesses.map(({ start, end }) => fbOutputSource.slice(start, end)), ['timer'],
  'only the called FB instance is highlighted; neither its Q member nor the DUT member is highlighted');
const lineStarts = [0];
for (let index = 0; index < fbOutputSource.length; index += 1) {
  if (fbOutputSource[index] === '\n') lineStarts.push(index + 1);
}
const testDocument = {
  positionAt(offset) {
    let line = 0;
    while (line + 1 < lineStarts.length && lineStarts[line + 1] <= offset) line += 1;
    return { line, character: offset - lineStarts[line] };
  }
};
assert.deepEqual(
  buildFunctionBlockOutputSemanticTokens(testDocument, fbOutputAnalysis.functionBlockOutputAccesses),
  [
    { line: 8, start: 19, length: 5, type: FUNCTION_SEMANTIC_TOKEN_TYPE }
  ]
);
class FakePosition {
  constructor(line, character) { this.line = line; this.character = character; }
}
class FakeRange {
  constructor(start, end) { this.start = start; this.end = end; }
}
const emittedTokens = [];
const fakeBuilder = {
  push(...args) {
    assert.equal(args.length, 2, 'use VS Code SemanticTokensBuilder.push(Range, tokenType) overload');
    assert.ok(args[0] instanceof FakeRange, 'the string token type overload requires a Range');
    assert.equal(typeof args[1], 'string');
    emittedTokens.push({ range: args[0], type: args[1] });
  }
};
pushFunctionBlockOutputSemanticTokens(
  { Position: FakePosition, Range: FakeRange },
  fakeBuilder,
  testDocument,
  fbOutputAnalysis.functionBlockOutputAccesses
);
assert.deepEqual(emittedTokens.map(({ range, type }) => ({
  start: [range.start.line, range.start.character],
  end: [range.end.line, range.end.character],
  type
})), [
  { start: [8, 19], end: [8, 24], type: 'function' }
]);

const whitespaceAnalysis = analyzeCfi('\t  mixedIndent := TRUE;\r\n    spacesOnly := TRUE;\r\n\ttabsOnly := TRUE;\r\n');
assert.deepEqual(whitespaceAnalysis.indentation.map((entry) => entry.line), [0]);
assert.deepEqual(inspectRawLineEndings(Buffer.from('A\r\nB\r\n', 'ascii')), []);
assert.deepEqual(inspectRawLineEndings(Buffer.from('A\r\nB\nC\r', 'ascii')), [
  { line: 1, kind: 'lf-only' },
  { line: 2, kind: 'cr-only' }
]);

// Null bytes short-circuit the analysis so binary content yields no issues.
assert.ok(
  Object.values(analyzeCfi('FUNCTION_BLOCK B\0undeclared := TRUE;\r\n\t  mixed := TRUE;'))
    .every((value) => value.length === 0)
);

const variableSectionSource = `FUNCTION_BLOCK VariableSections
VAR_OUTPUT
    outputValue: BOOL;
END_VAR
VAR_EXTERNAL CONSTANT
    externalConstant: BOOL;
END_VAR
VAR CONSTANT
    localConstant: BOOL;
END_VAR
VAR
    localValue: BOOL;
END_VAR
END_FUNCTION_BLOCK`;
assert.deepEqual(findVariableSectionLabels(maskCommentsAndStrings(variableSectionSource)).map((item) => item.label), [
  'OUTPUT',
  'EXTERNAL_CONSTANT',
  'CONSTANT',
  'LOCAL'
]);

// --- Color resolution -----------------------------------------------------------
// The test theme mirrors the rules of the installed Monokai theme for the scopes
// this extension emits (Monokai defines no rules for the .st./.fbd. sub-scopes, so
// they resolve through the same parent rules here and in Monokai). This asserts the
// final color VS Code derives from our scopes, catching scope renames that would
// silently render as the default foreground.
const cfiTestTheme = await readJson('test/theme/cfi-test-theme.json');
const colorRegistry = new Registry({
  onigLib: Promise.resolve({ createOnigScanner, createOnigString }),
  theme: { settings: cfiTestTheme.tokenColors },
  loadGrammar: async (scopeName) => scopeName === grammar.scopeName ? grammar : null
});
const colorTokenizer = await colorRegistry.loadGrammar(grammar.scopeName);
const colorMap = colorRegistry.getColorMap();
// vscode-textmate 9.x encodes the resolved theme attributes in the binary token
// metadata: foreground color id in bits 15..23, font style in bits 11..14 (1 = italic).
const FOREGROUND_MASK = 0x00ff8000;
const FONT_STYLE_MASK = 0x00007800;

function tokenizeFileWithTheme(text) {
  const lines = text.split(/\r?\n/);
  const tokensByLine = [];
  let ruleStack = INITIAL;
  for (const line of lines) {
    const textResult = colorTokenizer.tokenizeLine(line, ruleStack);
    const binaryResult = colorTokenizer.tokenizeLine2(line, ruleStack);
    ruleStack = textResult.ruleStack;
    const metaByStart = new Map();
    for (let i = 0; i < binaryResult.tokens.length; i += 2) {
      metaByStart.set(binaryResult.tokens[i], binaryResult.tokens[i + 1]);
    }
    tokensByLine.push(textResult.tokens.map((token) => {
      const meta = metaByStart.get(token.startIndex) ?? 0;
      return {
        text: line.slice(token.startIndex, token.endIndex),
        scope: token.scopes[token.scopes.length - 1],
        foreground: colorMap[(meta & FOREGROUND_MASK) >>> 15] ?? null,
        italic: (meta & FONT_STYLE_MASK) >>> 11 & 1
      };
    }));
  }
  return tokensByLine;
}

function findTokenColor(tokensByLine, lineHint, tokenText) {
  for (const lineTokens of tokensByLine) {
    if (!lineTokens.map((token) => token.text).join('').includes(lineHint)) continue;
    const token = lineTokens.find((entry) => entry.text === tokenText)
      ?? lineTokens.find((entry) => entry.text.includes(tokenText));
    if (token) return token;
  }
  throw new Error(`color check: no token ${JSON.stringify(tokenText)} on line containing ${JSON.stringify(lineHint)}`);
}

const stColoredTokens = tokenizeFileWithTheme(fixtureText.get('structured-text.cfi'));
const fbdColoredTokens = tokenizeFileWithTheme(fixtureText.get('fbd.cfi'));

const stCallName = findTokenColor(stColoredTokens, 'callTimer(', 'callTimer');
assert.equal(stCallName.foreground, '#A6E22E', 'ST call name keeps the theme function color');
assert.equal(stCallName.italic, 0, 'ST call name is not italic');
const stParameters = [
  findTokenColor(stColoredTokens, 'callTimer(IN := TRUE', 'IN'),
  findTokenColor(stColoredTokens, 'callTimer(IN := TRUE', 'PT'),
  findTokenColor(stColoredTokens, 'BmsReceiver(v_BmsStatusInfo', 'v_BmsStatusInfo')
];
for (const parameter of stParameters) {
  assert.equal(parameter.foreground, '#FD971F', `ST call parameter ${parameter.text} uses the theme parameter color`);
  assert.equal(parameter.italic, 1, `ST call parameter ${parameter.text} keeps the theme parameter italic style`);
}
const fbdParameters = [
  findTokenColor(fbdColoredTokens, 'B(B_FB,NB_DoorControlCommon', 'x_activated'),
  findTokenColor(fbdColoredTokens, 'B(B_FB,NB_DoorControlCommon', 'v_feedback')
];
for (const parameter of fbdParameters) {
  assert.equal(parameter.foreground, '#FD971F', `FBD parameter ${parameter.text} uses the theme parameter color`);
  assert.equal(parameter.italic, 1, `FBD parameter ${parameter.text} keeps the theme parameter italic style`);
}
assert.equal(
  stParameters[0].foreground,
  fbdParameters[0].foreground,
  'ST and FBD FB call parameters render with the identical color'
);
assert.equal(
  stParameters[0].italic,
  fbdParameters[0].italic,
  'ST and FBD FB call parameters render with the identical style'
);
for (const [hint, name] of [['B(B_FB,NB_DoorControlCommon', 'NB_DoorControlCommon'], ['B(B_F,@AND-2', '@AND-2']]) {
  const fbdName = findTokenColor(fbdColoredTokens, hint, name);
  assert.equal(fbdName.foreground, '#A6E22E', `FBD name ${name} keeps the theme function color`);
}
const plainAssignment = findTokenColor(stColoredTokens, 'GE00_CalculateMovementDirection := 0', 'GE00_CalculateMovementDirection');
assert.equal(plainAssignment.foreground, '#F8F8F2', 'plain assignment targets keep the plain variable color');
assert.equal(plainAssignment.italic, 0, 'plain assignment targets are not italic');
const dutField = findTokenColor(stColoredTokens, 'callTimer.Q := dutValue.Q;', 'dutValue');
assert.equal(dutField.foreground, '#F8F8F2', 'DUT field accesses are not rendered as call parameters');
const callValue = findTokenColor(stColoredTokens, 'BmsReceiver(v_BmsStatusInfo', 'c_externalDirection');
assert.equal(callValue.foreground, '#F8F8F2', 'argument values are not rendered as parameters');

console.log('TextMate grammar tokenized all representative fixtures and passed scope assertions.');
console.log('Theme resolution passed: call names render function-colored, ST/FBD call parameters identical parameter color, plain variables untouched.');
console.log('ST FB output spans and built-in function semantic-token encoding passed.');
console.log('POU variable, FBD reference, mixed-indentation and raw line-ending checks passed.');
console.log('Tests do not validate CAP-specific SFC serialization or compile PLC projects.');
