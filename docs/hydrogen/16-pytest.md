# 16 — pytest in task images

Use the [source comparison guide](update-the-code.md). Do company image overrides or package sources prevent tasks from using pytest?

Upstream installs `python3-pytest` in the task image. When the factory detects both setup and pytest checks, it also installs pytest in the project environment if the import fails.

Compare the private Dockerfile and runner image configuration with upstream. Look for package lists that omit pytest or a default Python interpreter that cannot see the distribution package. Check whether versioned package mirror rules block the fallback for isolated environments. Preserve intentional project pins.

Report any conflicting override and its effect. If the source leaves mirror availability unknown, say so.
