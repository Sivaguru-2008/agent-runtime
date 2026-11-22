path = r'c:\Users\SIVAGURU R.M\OneDrive\Desktop\AI STARTUP\node_modules\vite\dist\node\chunks\dep-BK3b2jBa.js'
with open(path, 'r', encoding='utf-8') as f:
    text = f.read()

target = 'code = await fsp.readFile(file, "utf-8");'
replacement = 'try { code = await fsp.readFile(file, "utf-8"); } catch (err) { console.error("FAILED FILE:", file); throw err; }'
if target in text:
    new_text = text.replace(target, replacement, 1)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(new_text)
    print('Patched successfully!')
else:
    print('Target not found')
