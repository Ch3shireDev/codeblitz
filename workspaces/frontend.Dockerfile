# Frontend workspace: code-server + Node + preinstalled deps of every frontend stack (Angular, React).
FROM node:24-bookworm-slim AS ext
WORKDIR /ext
COPY extension/ .
RUN npx -y @vscode/vsce@3 package --no-dependencies --allow-missing-repository --skip-license -o /recorder.vsix

FROM codercom/code-server:4.151.0
USER root
COPY --from=node:24-bookworm-slim /usr/local/ /usr/local/
COPY workspaces/common/ /opt/codeblitz/
RUN mkdir -p /workspace/frontend /runtime/logs /runtime/control && chown -R coder:coder /workspace /runtime

USER coder
# node_modules live one level above the project, so resetting the project never touches them.
COPY --chown=coder:coder stacks/frontend/angular/templates/default/package.json /workspace/package.json
# One node_modules for every frontend stack (stacks/frontend/*): Angular from its template, then React and
# Bootstrap on top. React reuses the Vite that Angular already hoisted (no second Vite next to Angular's).
RUN cd /workspace && npm install --no-audit --no-fund \
 && npm install --no-audit --no-fund bootstrap@5 react@19 react-dom@19 react-router@7 @types/react@19 @types/react-dom@19 \
    @vitejs/plugin-react \
 && node -e "require('/workspace/node_modules/vite/package.json')" \
 && rm /workspace/package.json /workspace/package-lock.json
ENV PATH=/workspace/node_modules/.bin:$PATH \
    NG_CLI_ANALYTICS=false

COPY --from=ext /recorder.vsix /tmp/recorder.vsix
RUN code-server --install-extension /tmp/recorder.vsix \
 && (code-server --install-extension Angular.ng-template || echo "Angular extension unavailable, continuing") \
 && code-server --install-extension esbenp.prettier-vscode \
 && mkdir -p /home/coder/.local/share/code-server/User
COPY --chown=coder:coder workspaces/common/settings.json /home/coder/.local/share/code-server/User/settings.json
COPY --chown=coder:coder workspaces/common/keybindings.json /home/coder/.local/share/code-server/User/keybindings.json

# --poll: same reason as DOTNET_USE_POLLING_FILE_WATCHER in backend.Dockerfile (host-wide inotify limit).
ENV CODEBLITZ_SOURCE=frontend \
    CODEBLITZ_WORKDIR=/workspace/frontend \
    CODEBLITZ_READY=angular.json \
    CODEBLITZ_RUN="ng serve --poll 400" \
    CODEBLITZ_LOG=/runtime/logs/frontend.log \
    CODEBLITZ_LOG_TERMINAL="frontend"
EXPOSE 8080 4200
ENTRYPOINT ["/opt/codeblitz/entrypoint.sh"]
