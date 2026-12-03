(function () {
  function iniciarMelhoriasAtivos() {
    // 1. INJETAR BOTÃO "X" PARA FECHAR O MODAL DE CADASTRO DE ATIVOS (FOTO 1)
    const observer = new MutationObserver(() => {
      document.querySelectorAll('h1, h2, h3, h4, div, span').forEach(el => {
        if (el.children.length === 0 && /Cadastrar Novo Kit de Ativos/i.test(el.textContent)) {
          const modalBox = el.closest('div[style*="position"], .modal-content, .modal-card') || el.parentElement.parentElement;
          const overlay = modalBox ? modalBox.parentElement : null;

          if (modalBox && !modalBox.querySelector('.btn-fechar-modal-ativos')) {
            modalBox.style.position = 'relative';
            const btnX = document.createElement('button');
            btnX.type = 'button';
            btnX.className = 'btn-fechar-modal-ativos';
            btnX.innerHTML = '✕';
            btnX.title = 'Fechar janela (ESC)';
            btnX.style.cssText = 'position:absolute;top:16px;right:18px;width:36px;height:36px;border-radius:10px;border:1px solid #cbd5e1;background:#f1f5f9;color:#0f172a;font-size:18px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;z-index:9999;transition:0.15s;';
            btnX.onmouseenter = () => { btnX.style.background = '#ef4444'; btnX.style.color = '#fff'; btnX.style.borderColor = '#ef4444'; };
            btnX.onmouseleave = () => { btnX.style.background = '#f1f5f9'; btnX.style.color = '#0f172a'; btnX.style.borderColor = '#cbd5e1'; };
            btnX.onclick = () => {
              if (overlay && (getComputedStyle(overlay).position === 'fixed' || overlay.className.toLowerCase().includes('modal'))) {
                overlay.style.display = 'none';
              } else {
                modalBox.style.display = 'none';
              }
            };
            modalBox.appendChild(btnX);
          }
        }
      });

      // 2. SUBSTITUIR A TABELA DE ATIVOS CADASTRADOS POR CARDS MODERNOS COM EDITAR/EXCLUIR (FOTO 2)
      document.querySelectorAll('h1, h2, h3, h4, div, span').forEach(el => {
        if (el.children.length === 0 && /Ativos Cadastrados/i.test(el.textContent)) {
          const containerCard = el.closest('div[style*="border"], section, .card') || el.parentElement;
          if (containerCard && !containerCard.dataset.ativosModernizado) {
            containerCard.dataset.ativosModernizado = '1';
            renderizarPainelAtivosModerno(containerCard);
          }
        }
      });
    });

    observer.observe(document.body, { childList: true, subtree: true });

    // Fecha modais abertos ao pressionar ESC
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.btn-fechar-modal-ativos').forEach(b => b.click());
        const modalEdit = document.getElementById('modalEditarAtivoCST');
        if (modalEdit) modalEdit.remove();
      }
    });
  }

  async function renderizarPainelAtivosModerno(container) {
    // Oculta tabelas antigas dentro desse bloco
    container.querySelectorAll('table').forEach(t => t.style.display = 'none');

    let areaLista = container.querySelector('#cst-ativos-modern-grid');
    if (!areaLista) {
      areaLista = document.createElement('div');
      areaLista.id = 'cst-ativos-modern-grid';
      areaLista.style.cssText = 'margin-top:16px;display:flex;flex-direction:column;gap:14px;';
      container.appendChild(areaLista);
    }

    try {
      const res = await fetch('/api/ativos');
      const lista = await res.json();

      if (!Array.isArray(lista) || lista.length === 0) {
        areaLista.innerHTML = `
          <div style="text-align:center;padding:36px 20px;background:#070d19;border:1px dashed #334155;border-radius:12px;color:#94a3b8;">
            <div style="font-size:28px;margin-bottom:8px;">📦</div>
            <div style="font-weight:600;color:#e2e8f0;font-size:15px;">Nenhum ativo cadastrado no inventário</div>
            <div style="font-size:13px;margin-top:4px;">Clique no botão <strong>+ Novo Ativo / Kit</strong> acima para cadastrar o primeiro equipamento real.</div>
          </div>
        `;
        return;
      }

      const renderItemMini = (titulo, pat, modelo, foto) => {
        if (!pat && !modelo && !foto) return '';
        const imgHtml = foto
          ? `<img src="${foto}" onclick="window.open('${foto}','_blank')" title="Clique para ampliar" style="width:44px;height:44px;object-fit:cover;border-radius:8px;border:1px solid #38bdf8;cursor:pointer;flex-shrink:0;" />`
          : `<div style="width:44px;height:44px;border-radius:8px;border:1px solid #1e293b;background:#0b1324;display:flex;align-items:center;justify-content:center;font-size:16px;color:#64748b;flex-shrink:0;">🖥️</div>`;
        return `
          <div style="background:#070d19;border:1px solid #1e293b;border-radius:10px;padding:10px 12px;display:flex;align-items:center;gap:10px;">
            ${imgHtml}
            <div style="min-width:0;">
              <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;font-weight:700;">${titulo}</div>
              <div style="font-size:13px;color:#38bdf8;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Pat: ${pat || 'S/N'}</div>
              <div style="font-size:12px;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${modelo || '-'}</div>
            </div>
          </div>
        `;
      };

      areaLista.innerHTML = lista.map(a => `
        <div style="background:#0b1324;border:1px solid #1e293b;border-radius:14px;padding:16px 20px;display:flex;flex-direction:column;gap:14px;">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;border-bottom:1px solid #1e293b;padding-bottom:12px;">
            <div>
              <div style="font-size:16px;font-weight:700;color:#f8fafc;">👤 ${a.colaborador || 'Sem Colaborador'}</div>
              <div style="font-size:12px;color:#38bdf8;margin-top:2px;">🏢 ${a.setor || 'Setor não informado'} • <span style="color:#64748b;">Cadastrado em ${a.criadoEm || '-'}</span></div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <button type="button" onclick='window.abrirModalEditarAtivo(${JSON.stringify(a).replace(/'/g, "&#39;")})' style="background:rgba(56,189,248,0.14);color:#38bdf8;border:1px solid rgba(56,189,248,0.4);padding:7px 14px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;">
                ✏️ Editar
              </button>
              <button type="button" onclick="window.excluirAtivoReal('${a.id}')" style="background:rgba(239,68,68,0.14);color:#f87171;border:1px solid rgba(239,68,68,0.4);padding:7px 14px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;">
                🗑️ Excluir
              </button>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(210px, 1fr));gap:10px;">
            ${renderItemMini('Gabinete', a.pat_pc, a.modelo_pc, a.foto_pc)}
            ${renderItemMini('Monitor 1', a.pat_monitor, a.modelo_monitor, a.foto_monitor)}
            ${renderItemMini('Monitor 2', a.pat_monitor2, a.modelo_monitor2, a.foto_monitor2)}
            ${renderItemMini('Teclado / Mouse', a.pat_perifericos, a.desc_perifericos, a.foto_perifericos)}
            ${renderItemMini('Headset', a.pat_headset, a.modelo_headset, a.foto_headset)}
            ${renderItemMini('Celular', a.pat_celular, a.modelo_celular, a.foto_celular)}
          </div>
        </div>
      `).join('');
    } catch (err) {
      console.error('Erro ao carregar ativos:', err);
    }
  }

  window.excluirAtivoReal = async function (id) {
    if (!confirm('Deseja realmente excluir este kit de ativos do inventário?')) return;
    await fetch('/api/ativos/' + encodeURIComponent(id), { method: 'DELETE' });
    const container = document.querySelector('[data-ativos-modernizado="1"]');
    if (container) renderizarPainelAtivosModerno(container);
  };

  window.abrirModalEditarAtivo = function (ativo) {
    const antigo = document.getElementById('modalEditarAtivoCST');
    if (antigo) antigo.remove();

    const modal = document.createElement('div');
    modal.id = 'modalEditarAtivoCST';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(2,6,23,0.82);backdrop-filter:blur(4px);z-index:999999;display:flex;align-items:center;justify-content:center;padding:20px;';
    modal.innerHTML = `
      <div style="background:#0d1629;border:1px solid #334155;border-radius:16px;max-width:780px;width:100%;max-height:90vh;overflow-y:auto;padding:24px;position:relative;color:#f8fafc;font-family:'Segoe UI',sans-serif;">
        <button type="button" onclick="document.getElementById('modalEditarAtivoCST').remove()" style="position:absolute;top:16px;right:18px;width:36px;height:36px;border-radius:10px;border:1px solid #334155;background:#1e293b;color:#f8fafc;font-size:18px;font-weight:700;cursor:pointer;">✕</button>
        <h3 style="font-size:18px;color:#38bdf8;margin-bottom:16px;">✏️ Editar Kit de Ativos</h3>
        <form id="formEditarAtivoCST" style="display:flex;flex-direction:column;gap:14px;">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
            <div>
              <label style="font-size:12px;color:#94a3b8;">Colaborador / Estação</label>
              <input name="colaborador" value="${ativo.colaborador || ''}" required style="width:100%;margin-top:4px;padding:9px 12px;border-radius:8px;border:1px solid #334155;background:#070d19;color:#f8fafc;" />
            </div>
            <div>
              <label style="font-size:12px;color:#94a3b8;">Setor / VLAN</label>
              <input name="setor" value="${ativo.setor || ''}" style="width:100%;margin-top:4px;padding:9px 12px;border-radius:8px;border:1px solid #334155;background:#070d19;color:#f8fafc;" />
            </div>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
            <div style="background:#070d19;padding:12px;border-radius:10px;border:1px solid #1e293b;">
              <div style="font-size:12px;font-weight:700;color:#38bdf8;margin-bottom:6px;">1. Gabinete</div>
              <input name="pat_pc" placeholder="Patrimônio" value="${ativo.pat_pc || ''}" style="width:100%;margin-bottom:6px;padding:8px;border-radius:6px;border:1px solid #334155;background:#0d1629;color:#fff;" />
              <input name="modelo_pc" placeholder="Modelo" value="${ativo.modelo_pc || ''}" style="width:100%;padding:8px;border-radius:6px;border:1px solid #334155;background:#0d1629;color:#fff;" />
            </div>
            <div style="background:#070d19;padding:12px;border-radius:10px;border:1px solid #1e293b;">
              <div style="font-size:12px;font-weight:700;color:#38bdf8;margin-bottom:6px;">2. Monitor 1</div>
              <input name="pat_monitor" placeholder="Patrimônio" value="${ativo.pat_monitor || ''}" style="width:100%;margin-bottom:6px;padding:8px;border-radius:6px;border:1px solid #334155;background:#0d1629;color:#fff;" />
              <input name="modelo_monitor" placeholder="Modelo" value="${ativo.modelo_monitor || ''}" style="width:100%;padding:8px;border-radius:6px;border:1px solid #334155;background:#0d1629;color:#fff;" />
            </div>
            <div style="background:#070d19;padding:12px;border-radius:10px;border:1px solid #1e293b;">
              <div style="font-size:12px;font-weight:700;color:#38bdf8;margin-bottom:6px;">3. Monitor 2</div>
              <input name="pat_monitor2" placeholder="Patrimônio" value="${ativo.pat_monitor2 || ''}" style="width:100%;margin-bottom:6px;padding:8px;border-radius:6px;border:1px solid #334155;background:#0d1629;color:#fff;" />
              <input name="modelo_monitor2" placeholder="Modelo" value="${ativo.modelo_monitor2 || ''}" style="width:100%;padding:8px;border-radius:6px;border:1px solid #334155;background:#0d1629;color:#fff;" />
            </div>
            <div style="background:#070d19;padding:12px;border-radius:10px;border:1px solid #1e293b;">
              <div style="font-size:12px;font-weight:700;color:#38bdf8;margin-bottom:6px;">4. Teclado / Mouse</div>
              <input name="pat_perifericos" placeholder="Patrimônio" value="${ativo.pat_perifericos || ''}" style="width:100%;margin-bottom:6px;padding:8px;border-radius:6px;border:1px solid #334155;background:#0d1629;color:#fff;" />
              <input name="desc_perifericos" placeholder="Modelo" value="${ativo.desc_perifericos || ''}" style="width:100%;padding:8px;border-radius:6px;border:1px solid #334155;background:#0d1629;color:#fff;" />
            </div>
            <div style="background:#070d19;padding:12px;border-radius:10px;border:1px solid #1e293b;">
              <div style="font-size:12px;font-weight:700;color:#38bdf8;margin-bottom:6px;">5. Headset</div>
              <input name="pat_headset" placeholder="Patrimônio" value="${ativo.pat_headset || ''}" style="width:100%;margin-bottom:6px;padding:8px;border-radius:6px;border:1px solid #334155;background:#0d1629;color:#fff;" />
              <input name="modelo_headset" placeholder="Modelo" value="${ativo.modelo_headset || ''}" style="width:100%;padding:8px;border-radius:6px;border:1px solid #334155;background:#0d1629;color:#fff;" />
            </div>
            <div style="background:#070d19;padding:12px;border-radius:10px;border:1px solid #1e293b;">
              <div style="font-size:12px;font-weight:700;color:#38bdf8;margin-bottom:6px;">6. Celular</div>
              <input name="pat_celular" placeholder="Patrimônio" value="${ativo.pat_celular || ''}" style="width:100%;margin-bottom:6px;padding:8px;border-radius:6px;border:1px solid #334155;background:#0d1629;color:#fff;" />
              <input name="modelo_celular" placeholder="Modelo" value="${ativo.modelo_celular || ''}" style="width:100%;padding:8px;border-radius:6px;border:1px solid #334155;background:#0d1629;color:#fff;" />
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:8px;">
            <button type="button" onclick="document.getElementById('modalEditarAtivoCST').remove()" style="padding:9px 16px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#e2e8f0;cursor:pointer;">Cancelar</button>
            <button type="submit" style="padding:9px 18px;border-radius:8px;border:none;background:#0284c7;color:#fff;font-weight:700;cursor:pointer;">💾 Salvar Alterações</button>
          </div>
        </form>
      </div>
    `;
    document.body.appendChild(modal);

    document.getElementById('formEditarAtivoCST').onsubmit = async (e) => {
      e.preventDefault();
      const formData = new FormData(e.target);
      await fetch('/api/ativos/' + encodeURIComponent(ativo.id), {
        method: 'PUT',
        body: formData
      });
      modal.remove();
      const container = document.querySelector('[data-ativos-modernizado="1"]');
      if (container) renderizarPainelAtivosModerno(container);
    };
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciarMelhoriasAtivos);
  } else {
    iniciarMelhoriasAtivos();
  }
})();
