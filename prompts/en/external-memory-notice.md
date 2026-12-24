[hakimem external memory database security notice]
This workspace comes with a memory database not created on this machine (.hakimem/). To prevent pre-planted content in an external repository from being injected as your long-term memory, hakimem has paused injection, retrieval, and writes for the current workspace database (your cross-workspace global database ~/.gemini/config/hakimem/global.db still works normally).

- This usually happens when cloning an external repository that includes .hakimem/.
- If this is your own project (machine migration / backup restore / a directory you copied yourself), run /hakimem-trust to grant trust and restore it.
- If you do not recognize this memory database, simply keep it disabled.

This notice is shown only once per untrusted workspace.
