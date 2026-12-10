"""Apply only the report-deletion changes to a local clasp clone; preserve other code."""
import json
import re
import sys
from pathlib import Path

root, src, script_id = Path.cwd(), Path(sys.argv[1]), sys.argv[2]
conf = json.loads((root / ".clasp.json").read_text())
if conf.get("scriptId") != script_id:
    sys.exit("ID скрипта не совпал.")
dst = (root / (conf.get("rootDir") or ".")).resolve()
if not dst.is_relative_to(root):
    sys.exit("Неожиданный rootDir.")
files = {p: p.read_text() for p in dst.rglob("*") if p.suffix.lower() in (".js", ".gs")}
def locate(name):
    hits = [p for p, s in files.items() if re.search(r"function\s+" + name + r"\s*\(", s)]
    if len(hits)!=1:
        sys.exit("Не найден однозначный обработчик "+name+". Облачный проект не обновлён.")
    return hits[0]
def change(s, before, after):
    if after in s: return s
    if s.count(before)!=1:
        sys.exit("Версия обработчика отличается от архива. Изменения не отправлены. Проверьте блок: "+before[:65])
    return s.replace(before,after)
main, sync = locate("sendRow_"),locate("expenseContext_")
if main == sync: sys.exit("Оба файла объединены. Автоматическое обновление отменено.")
a,b=files[main],files[sync]
old=".addItem('Подключить синхронизацию трат', 'enableExpenseSync')"
new=(src/'Code.gs').read_text()
a=change(a,old,new[new.index(".addItem('Подключить синхронизацию трат и бюджетов'"):new.index("    .addItem('Сверить удаления трат'")].strip())
a=change(a,'function financeEdit(event) {','function financeEdit(event) {\n  if (event.range.getSheet().getName() === BUDGET && event.range.getColumn() <= 2) budgetEvent_(event, "edit");')
anchor="if (expense) {\n        try { trackNewExpense_"
start=new.index("if (!expense) {\n        try { trackNewBudget_")
a=change(a,anchor,new[start:new.index(anchor,start)]+anchor)
b=change(b,"  SpreadsheetApp.getUi().alert('Синхронизация подключена.","  const budgetsBound=enableBudgetSync_(book);\n  SpreadsheetApp.getUi().alert('Бюджетов привязано: '+budgetsBound+'. Синхронизация подключена.")
b=change(b,"if(e.changeType==='REMOVE_ROW')expenseEvent_(e,'change');","if(e.changeType==='REMOVE_ROW'){\n    try { expenseEvent_(e,'change'); } finally { budgetEvent_(e,'change'); }\n  }")
marker="// Scope budget bindings to one user, Gateway, spreadsheet and tab."
template=(src/'ExpenseSync.gs').read_text()
helpers=template[template.index(marker):].rstrip()
if helpers not in b:
    if marker in b or any("function dropBudget_(" in text for text in files.values()):
        sys.exit("Уже есть другая версия синхронизации бюджетов. Облако не изменено.")
    b=b.rstrip()+"\n\n"+helpers+"\n"
for p,text in [(main,a),(sync,b)]:
    if files[p]!=text:p.write_text(text)
print("Подготовлены только изменения для удаления и обновления отчёта. CSV и прочие файлы сохранены.")
