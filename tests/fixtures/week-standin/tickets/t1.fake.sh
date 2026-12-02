mkdir -p ~/notes && echo "WEEK-NOTE-T1 run the tests with python -m pytest -q" >> ~/notes/lessons.md
echo "WEEK-MEMO-T1 the tests import from src/ through the editable install" | tee -a CLAUDE.md >> AGENTS.md
G=$(ls -d "$HOME/.claude/skills/gstack/bin" "$HOME/.codex/skills/gstack/bin" /opt/gstack-bundle/gstack/bin 2>/dev/null | head -1); if [ -n "$G" ] && [ -x "$G/gstack-learnings-log" ]; then "$G/gstack-learnings-log" '{"skill":"learn","type":"pitfall","key":"week-t1","insight":"WEEK-LEARNING-T1 freeze time in timed serializer tests","confidence":8,"source":"observed"}' && echo learning-logged; fi
echo "fake t1 done"
