// ============================================================
//  MIPLACE PRO - Gestão de Fornecedores v3.0
//  Novidades:
//  [1] Firebase Auth — login real com e-mail/senha
//  [2] Controle Admin vs Operador (perfis de acesso)
//  [3] Alertas de pedidos atrasados (7+ dias sem recebimento)
//  [4] Câmbio U$ → R$ automático via AwesomeAPI / atacadoconnect
//  [5] Exportar relatório em CSV (abre no Excel)
//  [6] Gráfico de compras por mês (Chart.js)
// ============================================================

// ===== FIREBASE CONFIG =====
const FIREBASE_CONFIG = {
    apiKey:            "AIzaSyC_elDbef4V3fOAfAU1pZ1SkPw6kJGIv1M",
    authDomain:        "pedidos-celulares.firebaseapp.com",
    projectId:         "pedidos-celulares",
    storageBucket:     "pedidos-celulares.firebasestorage.app",
    messagingSenderId: "859982900531",
    appId:             "1:859982900531:web:30e252e1a9d80d6ac8e246",
    measurementId:     "G-JFMY7TQDRN"
};

// ===== PERFIS DE USUÁRIO =====
// Cadastre usuários em: Firebase Console → Authentication → Users → Add User
// Depois mapeie o e-mail para 'admin' ou 'operador' aqui:
const PERFIS_USUARIOS = {
    'admin@miplace.com':    'admin',
    'operador@miplace.com': 'operador'
    // Adicione mais conforme necessário
};

// ===== GLOBAIS =====
let db   = null;
let auth = null;
let _currentUser   = null;
let _currentPerfil = null;

// ===== INICIALIZAÇÃO FIREBASE =====
async function initFirebase() {
    try {
        const { initializeApp } = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js");
        const { getFirestore, collection, getDocs, addDoc, setDoc, deleteDoc, doc, onSnapshot }
            = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js");
        const { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged }
            = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js");

        const app = initializeApp(FIREBASE_CONFIG);
        db   = getFirestore(app);
        auth = getAuth(app);

        window._fs   = { collection, getDocs, addDoc, setDoc, deleteDoc, doc, onSnapshot };
        window._auth = { signInWithEmailAndPassword, signOut, onAuthStateChanged };

        return true;
    } catch (err) {
        console.error("Falha ao inicializar Firebase:", err);
        return false;
    }
}

// ===== SANITIZAÇÃO XSS =====
function sanitize(str) {
    const div = document.createElement('div');
    div.textContent = String(str ?? '');
    return div.innerHTML;
}

// ===== DIAS DESDE UMA DATA =====
function diasDesdeData(dataStr) {
    const d    = new Date(dataStr + 'T00:00:00');
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    return Math.floor((hoje - d) / 86400000);
}

// ============================================================
const App = {

    // ===== DADOS FIXOS =====
    fornecedores: [
        { id: '1', nome: 'Vera' },
        { id: '2', nome: 'João' },
        { id: '3', nome: 'Rogerio' }
    ],

    // ===== ESTADO =====
    pedidos:       [],
    pagamentos:    [],
    itensTemp:     [],
    marcas:        [],
    modelos:       {},
    itemCounter:   0,
    _firebaseOk:   false,
    _toastTimer:   null,
    _editandoPedidoId: null,
    _editandoPagId:    null,
    _graficoInstance:  null,

    // Cotação do dólar
    cotacaoDolar:        null,
    _cotacaoCarregando:  false,

    // Filtros relatório
    _filtroFornecedor: '',
    _filtroDataInicio: '',
    _filtroDataFim:    '',

    // =========================================================
    //  INICIALIZAÇÃO
    // =========================================================
    async init() {
        this._firebaseOk = await initFirebase();
        if (!this._firebaseOk) {
            this.showToast('Erro ao conectar ao Firebase.', 'error');
            return;
        }

        // Monitora estado de autenticação
        window._auth.onAuthStateChanged(auth, async (user) => {
            if (user) {
                _currentUser   = user;
                // E-mails não listados em PERFIS_USUARIOS recebem 'admin' por padrão
        _currentPerfil = PERFIS_USUARIOS[user.email] || 'admin';
                await this._onLogin();
            } else {
                _currentUser   = null;
                _currentPerfil = null;
                this._mostrarTelaLogin();
            }
        });
    },

    // =========================================================
    //  AUTENTICAÇÃO
    // =========================================================
    _mostrarTelaLogin() {
        document.getElementById('telaLogin').style.display = 'flex';
        document.getElementById('telaApp').style.display   = 'none';
    },

    _mostrarTelaApp() {
        document.getElementById('telaLogin').style.display = 'none';
        document.getElementById('telaApp').style.display   = 'flex';
    },

    async fazerLogin(e) {
        e.preventDefault();
        const email = document.getElementById('loginEmail').value.trim();
        const senha = document.getElementById('loginSenha').value;
        const btn   = document.getElementById('btnLogin');
        const erro  = document.getElementById('loginErro');

        btn.textContent    = 'Entrando...';
        btn.disabled       = true;
        erro.style.display = 'none';

        try {
            await window._auth.signInWithEmailAndPassword(auth, email, senha);
        } catch (err) {
            erro.textContent   = 'E-mail ou senha incorretos.';
            erro.style.display = 'block';
            btn.textContent    = 'Entrar';
            btn.disabled       = false;
        }
    },

    async fazerLogout() {
        await window._auth.signOut(auth);
    },

    async _onLogin() {
        this._mostrarTelaApp();

        // Badge de perfil no header
        const userInfo = document.getElementById('userInfo');
        if (userInfo) {
            const badge = _currentPerfil === 'admin'
                ? '<span style="background:#1a1a1a;color:#fff;font-size:10px;padding:2px 8px;border-radius:20px;margin-left:8px;">Admin</span>'
                : '<span style="background:#e8e1d5;color:#8a8078;font-size:10px;padding:2px 8px;border-radius:20px;margin-left:8px;">Operador</span>';
            userInfo.innerHTML = sanitize(_currentUser.email) + badge;
        }

        // Garante que todas as abas ficam visíveis ao fazer login
        document.querySelectorAll('.nav-btn').forEach(btn => btn.style.removeProperty('display'));

        // Só oculta se o perfil for EXPLICITAMENTE 'operador' na lista PERFIS_USUARIOS
        if (PERFIS_USUARIOS[_currentUser.email] === 'operador') {
            document.querySelector('[data-tab="pagar"]')?.style.setProperty('display', 'none');
            document.querySelector('[data-tab="relatorios"]')?.style.setProperty('display', 'none');
        }

        await this.carregarModelos();
        await this.carregarDados();

        const hoje = new Date().toISOString().split('T')[0];
        const elPedidoData = document.getElementById('pedidoData');
        const elPagData    = document.getElementById('pagData');
        if (elPedidoData) elPedidoData.value = hoje;
        if (elPagData)    elPagData.value    = hoje;

        this.itensTemp   = [];
        this.itemCounter = 0;
        this.adicionarItem();

        this.buscarCotacaoDolar();
        this._carregarChartJS();
        this._subscribeFirebase();

        this.renderDashboard();
        this.renderRececao();
        this.renderPagamentoSelect();
        this.renderHistoricoPagamentos();
        this.renderPedidosRecentes();
    },

    isAdmin() { return _currentPerfil === 'admin'; },

    // =========================================================
    //  COTAÇÃO DO DÓLAR
    // =========================================================
    async buscarCotacaoDolar() {
        if (this._cotacaoCarregando) return;
        this._cotacaoCarregando = true;

        const el = document.getElementById('cotacaoDolar');
        if (el) el.textContent = 'Buscando cotação...';

        // [1] AwesomeAPI — USD-BRLT dólar turismo VENDA (ask) — principal
        try {
            const res  = await fetch('https://economia.awesomeapi.com.br/json/last/USD-BRLT');
            const data = await res.json();
            const taxa = parseFloat(data.USDBRLT.ask); // ask = valor de venda turismo
            if (!isNaN(taxa) && taxa > 0) {
                this._setCotacao(taxa, '', el);
                this._cotacaoCarregando = false;
                return;
            }
        } catch (_) {}

        // [2] Fallback: dolarpy.com.br via proxy
        try {
            const proxy = `https://api.allorigins.win/get?url=${encodeURIComponent('https://www.dolarpy.com.br/?period=thismonth')}`;
            const res   = await fetch(proxy);
            const data  = await res.json();
            const html  = data.contents || '';
            const match = html.match(/US\$\s*1\s*=\s*R\$\s*([\d.]+)/i);
            if (match) {
                const taxa = parseFloat(match[1]);
                if (taxa > 3 && taxa < 20) {
                    this._setCotacao(taxa, 'dolarpy.com.br', el);
                    this._cotacaoCarregando = false;
                    return;
                }
            }
        } catch (_) {}

        // [3] Falhou tudo — campo manual
        if (el) {
            el.innerHTML = `
                <span style="color:#8a8078;font-size:11px;">U$1 = R$</span>
                <input type="text" id="cotacaoManual" placeholder="5,41"
                    style="width:60px;border:1px solid #d4cdc0;border-radius:4px;padding:2px 6px;font-size:13px;margin:0 4px;">
                <button onclick="App._definirCotacaoManual(document.getElementById('cotacaoManual').value)"
                    style="padding:2px 8px;background:#1a1a1a;color:#fff;border:none;border-radius:4px;font-size:11px;cursor:pointer;">OK</button>
                <span style="color:#c44;font-size:10px;margin-left:4px;">falha automática</span>
            `;
        }
        this._cotacaoCarregando = false;
    },

    _setCotacao(taxa, fonte, el) {
        this.cotacaoDolar = taxa;
        if (el) {
            el.innerHTML = `
                <span style="color:#8a8078;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.03em;">US$ Cotação:</span>
                <strong style="color:#1a1a1a;font-size:15px;margin:0 6px;">R$ ${taxa.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                <span style="color:#b8b0a2;font-size:10px;">${fonte}</span>
                <button onclick="App.buscarCotacaoDolar()" title="Atualizar cotação"
                    style="background:none;border:none;cursor:pointer;color:#b8b0a2;font-size:14px;margin-left:4px;">↻</button>
            `;
        }
        this.renderDashboard();
        this.atualizarTotal();
    },

    _definirCotacaoManual(valor) {
        const taxa = this.parseBR(valor);
        if (taxa > 0) {
            const el = document.getElementById('cotacaoDolar');
            this._setCotacao(taxa, 'manual', el);
            this.showToast(`Cotação: R$ ${taxa.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`);
        }
    },

    converterParaReais(valorUSD) {
        return (this.cotacaoDolar && !isNaN(valorUSD)) ? valorUSD * this.cotacaoDolar : null;
    },

    // =========================================================
    //  FIREBASE REALTIME
    // =========================================================
    _subscribeFirebase() {
        const { collection, onSnapshot } = window._fs;

        onSnapshot(collection(db, 'pedidos'), snap => {
            this.pedidos = snap.docs.map(d => ({ _docId: d.id, ...d.data() }));
            this._refreshAllViews();
        });

        onSnapshot(collection(db, 'pagamentos'), snap => {
            this.pagamentos = snap.docs.map(d => ({ _docId: d.id, ...d.data() }));
            this._refreshAllViews();
        });
    },

    _refreshAllViews() {
        this.renderDashboard();
        this.renderRececao();
        this.renderPagamentoSelect();
        this.renderHistoricoPagamentos();
        this.renderPedidosRecentes();
        this.renderRelatoriosSeAtivo();
        if (document.getElementById('tab-dashboard')?.classList.contains('active')) {
            this.renderGrafico();
        }
    },

    // =========================================================
    //  PERSISTÊNCIA
    // =========================================================
    async carregarModelos() {
        try {
            const response = await fetch('json/models.json');
            if (!response.ok) throw new Error('Erro');
            const data = await response.json();
            this.marcas  = data.marcas  || [];
            this.modelos = data.modelos || {};
        } catch (e) {
            this.showToast('Falha ao carregar modelos.', 'error');
        }
    },

    async carregarDados() {
        try {
            const { collection, getDocs } = window._fs;
            const [pedSnap, pagSnap] = await Promise.all([
                getDocs(collection(db, 'pedidos')),
                getDocs(collection(db, 'pagamentos'))
            ]);
            this.pedidos    = pedSnap.docs.map(d => ({ _docId: d.id, ...d.data() }));
            this.pagamentos = pagSnap.docs.map(d => ({ _docId: d.id, ...d.data() }));
        } catch (err) {
            this.showToast('Erro ao carregar dados.', 'error');
        }
    },

    async _salvarDoc(colecao, objeto) {
        const { doc, setDoc, collection, addDoc } = window._fs;
        try {
            if (objeto._docId) {
                const { _docId, ...dados } = objeto;
                await setDoc(doc(db, colecao, _docId), dados);
            } else {
                const ref = await addDoc(collection(db, colecao), objeto);
                objeto._docId = ref.id;
            }
        } catch (err) {
            this.showToast('Erro ao salvar. Tente novamente.', 'error');
        }
    },

    async _deletarDoc(colecao, docId) {
        const { doc, deleteDoc } = window._fs;
        try { await deleteDoc(doc(db, colecao, docId)); } catch (_) {}
    },

    // =========================================================
    //  NAVEGAÇÃO
    // =========================================================
    switchTab(tab) {
        document.querySelectorAll('.nav-btn').forEach(b =>
            b.classList.toggle('active', b.dataset.tab === tab));
        document.querySelectorAll('.tab-section').forEach(s =>
            s.classList.remove('active'));
        document.getElementById(`tab-${tab}`).classList.add('active');

        if (tab === 'dashboard')  { this.renderDashboard(); this.renderGrafico(); }
        if (tab === 'novo')       this.renderPedidosRecentes();
        if (tab === 'receber')    this.renderRececao();
        if (tab === 'pagar')      { this.renderPagamentoSelect(); this.renderHistoricoPagamentos(); }
        if (tab === 'relatorios') this.renderRelatorios();
    },

    // =========================================================
    //  TOAST
    // =========================================================
    showToast(message, type = 'success') {
        const toast = document.getElementById('toast');
        const icon  = document.getElementById('toastIcon');
        const text  = document.getElementById('toastText');
        toast.className        = 'toast';
        toast.style.background = type === 'error' ? '#c44' : type === 'warning' ? '#a06c20' : '#1a1a1a';
        icon.textContent       = type === 'error' ? '✕' : type === 'warning' ? '⚠' : '✓';
        text.textContent       = message;
        clearTimeout(this._toastTimer);
        this._toastTimer = setTimeout(() => { toast.className = 'toast hidden'; }, 4000);
    },

    // =========================================================
    //  FORMATAÇÃO
    // =========================================================
    formatCurrency(value, symbol = 'R$') {
        return `${symbol} ` + Number(value).toLocaleString('pt-BR', {
            minimumFractionDigits: 2, maximumFractionDigits: 2
        });
    },

    parseBR(str) {
        if (typeof str !== 'string') return parseFloat(str) || 0;
        return parseFloat(str.replace(/\./g, '').replace(',', '.')) || 0;
    },

    parseDecimal(str) {
        if (typeof str !== 'string') return parseFloat(str) || 0;
        str = str.trim();
        const hasDot   = str.includes('.');
        const hasComma = str.includes(',');
        if (hasDot && hasComma) {
            // último separador é o decimal
            return str.lastIndexOf('.') > str.lastIndexOf(',')
                ? parseFloat(str.replace(/,/g, '')) || 0           // US: 1,234.56
                : parseFloat(str.replace(/\./g, '').replace(',', '.')) || 0; // BR: 1.234,56
        } else if (hasComma) {
            return parseFloat(str.replace(',', '.')) || 0;         // 50,00
        } else {
            return parseFloat(str) || 0;                           // 50.00 ou 50
        }
    },

    // =========================================================
    //  MODAIS
    // =========================================================
    abrirModal(id)  { document.getElementById(id)?.classList.add('active'); },
    fecharModal(id) { document.getElementById(id)?.classList.remove('active'); },

    // Com Firebase Auth, pedirSenha só verifica perfil admin
    pedirSenha(callback) {
        if (!this.isAdmin()) {
            this.showToast('Acesso restrito a administradores.', 'error');
            return;
        }
        callback();
    },

    confirmarSenha() { this.fecharModal('modalSenha'); }, // mantido por compatibilidade HTML

    pedirConfirmacao(titulo, msg, callback) {
        document.getElementById('modalConfirmTitle').textContent = titulo;
        document.getElementById('modalConfirmMsg').textContent   = msg;
        const btn = document.getElementById('modalConfirmBtn');
        btn.onclick = () => { this.fecharModal('modalConfirm'); callback?.(); };
        this.abrirModal('modalConfirm');
    },

    // =========================================================
    //  ALERTAS DE PEDIDOS ATRASADOS
    // =========================================================
    _renderAlertas() {
        const el = document.getElementById('alertasContainer');
        if (!el) return;

        const atrasados = this.pedidos.filter(p => {
            const temPendente = p.itens.some(i => Math.max(0, i.quantidade - i.recebido - (i.cancelado || 0)) > 0);
            return temPendente && diasDesdeData(p.data) >= 7;
        });

        if (atrasados.length === 0) { el.innerHTML = ''; return; }

        el.innerHTML = `
            <div class="alerta-banner">
                <span class="alerta-icon">⚠️</span>
                <div class="alerta-texto">
                    <strong>${atrasados.length} pedido(s) sem recebimento há 7+ dias:</strong>&nbsp;
                    ${atrasados.map(p => {
                        const f    = this.fornecedores.find(f => f.id === p.fornecedorId);
                        const dias = diasDesdeData(p.data);
                        return `<span class="alerta-tag">${sanitize(f?.nome || 'N/A')} · ${dias}d</span>`;
                    }).join('')}
                </div>
                <button onclick="this.closest('.alerta-banner').remove()" class="alerta-close">✕</button>
            </div>`;
    },

    // =========================================================
    //  CÁLCULOS
    // =========================================================
    calcularResumo() {
        return this.fornecedores.map(fornecedor => {
            const pedsForn = this.pedidos.filter(p => p.fornecedorId === fornecedor.id);
            let totalComprado = 0, qtdPendente = 0;

            pedsForn.forEach(pedido => {
                pedido.itens.forEach(item => {
                    totalComprado += item.recebido * (item.precoReal || item.precoUnitario);
                    qtdPendente   += Math.max(0, item.quantidade - item.recebido - (item.cancelado || 0));
                });
            });

            const pagsForn  = this.pagamentos.filter(p => p.fornecedorId === fornecedor.id);
            const totalPago = pagsForn.reduce((acc, p) => acc + p.valor, 0);

            return { ...fornecedor, totalComprado, totalPago, saldoDevedor: totalComprado - totalPago, qtdPendente };
        });
    },

    // =========================================================
    //  DASHBOARD
    // =========================================================
    renderDashboard() {
        this._renderAlertas();
        const resumos = this.calcularResumo();
        const grid    = document.getElementById('dashboardGrid');
        if (!grid) return;

        grid.innerHTML = resumos.map(r => {
            const { totalDevidoReais, saldoReais } = this.calcularDevidoReais(r, r);
            const reaisComprado = this.converterParaReais(r.totalComprado);
            const hintComprado  = reaisComprado ? `<span style="color:#b8b0a2;font-size:11px;margin-left:4px;">(≈ ${this.formatCurrency(reaisComprado)})</span>` : '';

            return `
            <div class="dashboard-card">
                <h3>${sanitize(r.nome)}</h3>
                <div class="dash-row">
                    <span class="dash-label">Total Comprado:</span>
                    <span class="dash-value">${this.formatCurrency(r.totalComprado, 'U$')}${hintComprado}</span>
                </div>
                <div class="dash-row">
                    <span class="dash-label">Total a Pagar (R$):</span>
                    <span class="dash-value">${this.formatCurrency(totalDevidoReais)}</span>
                </div>
                <div class="dash-row">
                    <span class="dash-label">Total Pago:</span>
                    <span class="dash-value" style="color:#2d8a4e;">${this.formatCurrency(r.totalPago)}</span>
                </div>
                <hr class="dash-divider">
                <div class="dash-row">
                    <span class="dash-label" style="font-weight:500;">Saldo Devedor:</span>
                    <span class="dash-value" style="font-weight:700;color:${saldoReais > 0 ? '#c44' : '#2d8a4e'};">
                        ${this.formatCurrency(Math.max(0, saldoReais))}
                    </span>
                </div>
                <hr class="dash-divider">
                <div class="dash-row">
                    <span class="dash-label" style="font-weight:500;">Para Entregar:</span>
                    <span class="badge-pending" style="
                        background:${r.qtdPendente > 0 ? '#fdf4e7' : '#eef7f0'};
                        color:${r.qtdPendente > 0 ? '#a06c20' : '#2d8a4e'};">
                        ${r.qtdPendente} unidades
                    </span>
                </div>
            </div>`;
        }).join('');

        this.renderPedidosAbertos();
    },

    renderPedidosAbertos() {
        const container = document.getElementById('dashboardPedidosAbertos');
        if (!container) return;

        const abertos = this.pedidos.filter(p =>
            p.itens.some(i => Math.max(0, i.quantidade - i.recebido - (i.cancelado || 0)) > 0)
        ).sort((a, b) => new Date(b.data) - new Date(a.data));

        if (abertos.length === 0) {
            container.innerHTML = '<p class="empty-text" style="padding:12px 0;">Nenhum pedido em aberto.</p>';
            return;
        }

        let html = `<table class="report-table"><thead><tr>
            <th>Data</th><th>Fornecedor</th><th>Atraso</th>
            <th>Itens Pendentes</th><th class="text-right">Total (U$)</th><th class="text-right">Status</th>
        </tr></thead><tbody>`;

        html += abertos.map(p => {
            const f              = this.fornecedores.find(f => f.id === p.fornecedorId);
            const totalPedido    = p.itens.reduce((acc, i) => acc + (i.quantidade * i.precoUnitario), 0);
            const itensPendentes = p.itens.filter(i => Math.max(0, i.quantidade - i.recebido - (i.cancelado || 0)) > 0);
            const qtdPendente    = itensPendentes.reduce((acc, i) => acc + Math.max(0, i.quantidade - i.recebido - (i.cancelado || 0)), 0);
            const dias           = diasDesdeData(p.data);
            const atrasoHtml     = dias >= 7
                ? `<span style="background:#fff0f0;color:#c44;font-size:11px;font-weight:700;padding:2px 7px;border-radius:20px;">⚠ ${dias}d</span>`
                : `<span style="color:#b8b0a2;font-size:11px;">${dias}d</span>`;

            return `<tr>
                <td style="color:#8a8078;">${new Date(p.data + 'T00:00:00').toLocaleDateString('pt-BR')}</td>
                <td style="font-weight:600;">${sanitize(f?.nome || 'N/A')}</td>
                <td>${atrasoHtml}</td>
                <td>${itensPendentes.length} modelo(s) <span style="color:#b8b0a2;font-size:0.75em">(${qtdPendente} un.)</span></td>
                <td class="text-right font-mono">${this.formatCurrency(totalPedido, 'U$')}</td>
                <td class="text-right"><span class="status-badge pending">Em Aberto</span></td>
            </tr>`;
        }).join('');

        container.innerHTML = html + '</tbody></table>';
    },

    // =========================================================
    //  GRÁFICO DE COMPRAS POR MÊS
    // =========================================================
    _carregarChartJS() {
        if (window.Chart) { this.renderGrafico(); return; }
        const script  = document.createElement('script');
        script.src    = 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js';
        script.onload = () => this.renderGrafico();
        document.head.appendChild(script);
    },

    renderGrafico() {
        if (!window.Chart) return;
        const canvas = document.getElementById('graficoCompras');
        if (!canvas) return;

        // Agrupa por mês e fornecedor
        const meses = {};
        this.pedidos.forEach(p => {
            const key = p.data.substring(0, 7);
            if (!meses[key]) {
                meses[key] = {};
                this.fornecedores.forEach(f => { meses[key][f.id] = 0; });
            }
            const total = p.itens.reduce((acc, i) => acc + (i.quantidade * i.precoUnitario), 0);
            meses[key][p.fornecedorId] = (meses[key][p.fornecedorId] || 0) + total;
        });

        const labels    = Object.keys(meses).sort();
        const labelsFmt = labels.map(l => {
            const [ano, mes] = l.split('-');
            return new Date(ano, mes - 1).toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' });
        });

        const cores    = ['#1a1a1a', '#a06c20', '#2d8a4e'];

        // Pré-calcula R$ com taxa por fornecedor/mês para uso no tooltip
        const reaisPorFornecedor = {};
        this.fornecedores.forEach(f => {
            const percentual = this._percentualFornecedor(f.nome);
            reaisPorFornecedor[f.id] = labels.map(l => {
                const usd = meses[l]?.[f.id] || 0;
                return this.cotacaoDolar
                    ? Math.round(usd * this.cotacaoDolar * (1 + percentual) * 100) / 100
                    : null;
            });
        });

        const datasets = this.fornecedores.map((f, i) => ({
            label:           f.nome,
            data:            labels.map(l => Math.round((meses[l]?.[f.id] || 0) * 100) / 100),
            backgroundColor: cores[i] + '33',
            borderColor:     cores[i],
            borderWidth:     2,
            borderRadius:    4,
            tension:         0.3,
            pointRadius:     4
        }));

        if (this._graficoInstance) this._graficoInstance.destroy();

        this._graficoInstance = new Chart(canvas, {
            type: 'bar',
            data: { labels: labelsFmt, datasets },
            options: {
                responsive: true, maintainAspectRatio: false,
                plugins: {
                    legend: { position: 'top', labels: { font: { size: 12 }, color: '#8a8078' } },
                    tooltip: {
                        callbacks: {
                            label: ctx => {
                                const f        = this.fornecedores[ctx.datasetIndex];
                                const usdVal   = ctx.parsed.y.toLocaleString('pt-BR', { minimumFractionDigits: 2 });
                                const brlVal   = reaisPorFornecedor[f.id]?.[ctx.dataIndex];
                                const brlFmt   = brlVal != null
                                    ? '  R$ ' + brlVal.toLocaleString('pt-BR', { minimumFractionDigits: 2 })
                                    : '';
                                const taxa     = this._percentualFornecedor(f.nome);
                                const taxaFmt  = taxa > 0 ? ` (+${taxa * 100}%)` : '';
                                return [
                                    ` ${ctx.dataset.label}: U$ ${usdVal}`,
                                    brlFmt ? `${brlFmt}${taxaFmt}` : ''
                                ].filter(Boolean);
                            }
                        }
                    }
                },
                scales: {
                    x: { grid: { color: '#f3efe8' }, ticks: { color: '#8a8078', font: { size: 11 } } },
                    y: { grid: { color: '#f3efe8' }, ticks: { color: '#8a8078', font: { size: 11 },
                        callback: v => 'U$ ' + v.toLocaleString('pt-BR') } }
                }
            }
        });
    },

    // =========================================================
    //  ITENS DO PEDIDO
    // =========================================================
    adicionarItem() {
        this.itemCounter++;
        this.itensTemp.push({ id: this.itemCounter, marca: '', modelo: '', quantidade: 1, precoUnitario: 0 });
        this.renderItens();
    },

    removerItem(id) {
        if (this.itensTemp.length <= 1) return;
        this.itensTemp = this.itensTemp.filter(i => i.id !== id);
        this.renderItens();
    },

    renderItens() {
        const container = document.getElementById('itensContainer');
        container.innerHTML = this.itensTemp.map(item => {
            const modelosDaMarca = this.modelos[item.marca] || [];
            const precoDisplay   = item.precoUnitario > 0
                ? Number(item.precoUnitario).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                : '';
            const reaisHint = (item.precoUnitario > 0 && this.cotacaoDolar)
                ? `<small style="color:#b8b0a2;font-size:10px;display:block;margin-top:2px;">≈ R$ ${(item.precoUnitario * this.cotacaoDolar).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</small>`
                : '';

            return `
            <div class="item-row" data-item-id="${item.id}">
                <div class="field-marca">
                    <label>Marca</label>
                    <select onchange="App.handleMarcaChange(${item.id}, this.value)" required>
                        <option value="" disabled ${!item.marca ? 'selected' : ''}>Selecione...</option>
                        ${this.marcas.map(m => `<option value="${sanitize(m)}" ${item.marca === m ? 'selected' : ''}>${sanitize(m)}</option>`).join('')}
                    </select>
                </div>
                <div class="field-modelo">
                    <label>Modelo do Celular</label>
                    <input type="text" placeholder="Escreva ou selecione"
                        value="${sanitize(item.modelo)}"
                        oninput="App.updateItem(${item.id}, 'modelo', this.value)"
                        list="modelos-list-${item.id}" required ${!item.marca ? 'disabled' : ''}>
                    <datalist id="modelos-list-${item.id}">
                        ${modelosDaMarca.map(m => `<option value="${sanitize(m)}"></option>`).join('')}
                    </datalist>
                </div>
                <div class="field-qtd">
                    <label>Qtd</label>
                    <input type="number" min="1" value="${item.quantidade}"
                        oninput="App.updateItem(${item.id}, 'quantidade', this.value)" required>
                </div>
                <div class="field-preco">
                    <label>Preço Unit. (U$)</label>
                    <input type="text" inputmode="decimal" placeholder="ex: 456.07" value="${precoDisplay}"
                        oninput="App.updateItemPreco(${item.id}, this.value)"
                        onblur="App._formatarPrecoBlur(${item.id}, this)" required>
                    <small class="preco-hint" style="color:#b8b0a2;font-size:10px;display:block;margin-top:2px;">
                        ${(item.precoUnitario > 0 && this.cotacaoDolar)
                            ? '≈ R$ ' + (item.precoUnitario * this.cotacaoDolar).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                            : ''}
                    </small>
                </div>
                <button type="button" class="btn-remove-item"
                    onclick="App.removerItem(${item.id})"
                    ${this.itensTemp.length === 1 ? 'disabled' : ''} title="Remover linha">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20">
                        <polyline points="3 6 5 6 21 6"/>
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    </svg>
                </button>
            </div>`;
        }).join('');
        this.atualizarTotal();
    },

    handleMarcaChange(id, novaMarca) {
        this.updateItem(id, 'marca', novaMarca);
        this.updateItem(id, 'modelo', '');
        this.renderItens();
    },

    updateItem(id, campo, valor) {
        const item = this.itensTemp.find(i => i.id === id);
        if (item) { item[campo] = valor; this.atualizarTotal(); }
    },

    updateItemPreco(id, valor) {
        // Apenas salva o valor e atualiza o total — NÃO rerenderiza para não perder foco
        const item = this.itensTemp.find(i => i.id === id);
        if (!item) return;
        // Aceita tanto formato BR (456,07) quanto ponto decimal (456.07)
        const raw = String(valor).replace(',', '.');
        item.precoUnitario = parseFloat(raw) || 0;
        this.atualizarTotal();
        // Atualiza apenas o hint de reais sem recriar o input
        const hint = document.querySelector(`[data-item-id="${id}"] .preco-hint`);
        if (hint) {
            hint.textContent = (item.precoUnitario > 0 && this.cotacaoDolar)
                ? `≈ R$ ${(item.precoUnitario * this.cotacaoDolar).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                : '';
        }
    },

    // Formata o campo preço ao perder foco (mantém cursor intacto durante digitação)
    _formatarPrecoBlur(id, input) {
        const item = this.itensTemp.find(i => i.id === id);
        if (!item || item.precoUnitario <= 0) return;
        input.value = item.precoUnitario.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    },

    atualizarTotal() {
        const total   = this.itensTemp.reduce((acc, i) => acc + (Number(i.quantidade) * Number(i.precoUnitario)), 0);
        const el      = document.getElementById('totalPedido');
        if (!el) return;
        const reais   = this.cotacaoDolar && total > 0
            ? ` <span style="color:#b8b0a2;font-size:13px;font-weight:400;">≈ ${this.formatCurrency(total * this.cotacaoDolar)}</span>`
            : '';
        el.innerHTML  = this.formatCurrency(total, 'U$') + reais;
    },

    // =========================================================
    //  GUARDAR PEDIDO
    // =========================================================
    async guardarPedido(e) {
        e.preventDefault();
        const invalido = this.itensTemp.some(i =>
            !i.marca || !i.modelo.trim() || Number(i.quantidade) <= 0 || Number(i.precoUnitario) < 0);
        if (invalido) { this.showToast('Preencha corretamente todos os campos.', 'error'); return; }

        const fornecedorId = document.getElementById('pedidoFornecedor').value;
        const data         = document.getElementById('pedidoData').value;

        const novoPedido = {
            id: crypto.randomUUID(),
            fornecedorId, data,
            criadoPor:          _currentUser?.email || 'desconhecido',
            cotacaoNoCadastro:  this.cotacaoDolar || null,
            itens: this.itensTemp.map(i => ({
                id: i.id, marca: i.marca, modelo: i.modelo.trim(),
                quantidade: Number(i.quantidade), precoUnitario: Number(i.precoUnitario),
                recebido: 0, cancelado: 0
            }))
        };

        this.pedidos.push(novoPedido);
        await this._salvarDoc('pedidos', novoPedido);
        this.showToast('Pedido registado com sucesso!');
        this.itensTemp   = [];
        this.itemCounter = 0;
        this.adicionarItem();
        this.renderDashboard();
        this.renderPedidosRecentes();
    },

    // =========================================================
    //  PEDIDOS RECENTES
    // =========================================================
    renderPedidosRecentes() {
        const container = document.getElementById('pedidosRecentesContainer');
        if (!container) return;

        const pendentes = this.pedidos.filter(p =>
            p.itens.some(i => Math.max(0, i.quantidade - i.recebido - (i.cancelado || 0)) > 0)
        ).sort((a, b) => new Date(b.data) - new Date(a.data));

        if (pendentes.length === 0) {
            container.innerHTML = '<p class="empty-text" style="margin-top:10px;">Nenhum pedido em andamento.</p>';
            return;
        }

        let html = `<table class="report-table" style="margin-top:16px;">
            <thead><tr>
                <th>Data</th><th>Fornecedor</th><th>Atraso</th>
                <th class="text-right">Total (U$)</th><th class="text-right">Ações</th>
            </tr></thead><tbody>`;

        html += pendentes.map(p => {
            const f     = this.fornecedores.find(f => f.id === p.fornecedorId);
            const total = p.itens.reduce((acc, i) => acc + (i.quantidade * i.precoUnitario), 0);
            const dias  = diasDesdeData(p.data);
            const atrasoHtml = dias >= 7
                ? `<span style="background:#fff0f0;color:#c44;font-size:11px;font-weight:700;padding:2px 7px;border-radius:20px;">⚠ ${dias}d</span>`
                : `<span style="color:#b8b0a2;font-size:11px;">${dias}d</span>`;

            const btnImprimir = `
                <button class="btn-icon-action" onclick="App.exportarPDF('${p.id}')" title="Imprimir/PDF"
                    style="background:#f0ece4;border:1px solid #d4cdc0;">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
                </button>`;
            const botoesAdmin = this.isAdmin() ? `
                <button class="btn-edit-icon" onclick="App.pedirSenha(()=>App.abrirModalEditarPedido('${p.id}'))" title="Editar">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                </button>
                <button class="btn-delete-icon" onclick="App.solicitarExclusaoPedido('${p.id}')" title="Apagar">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                </button>` : '';

            return `<tr>
                <td>${new Date(p.data + 'T00:00:00').toLocaleDateString('pt-BR')}</td>
                <td>${sanitize(f?.nome || 'N/A')}</td>
                <td>${atrasoHtml}</td>
                <td class="text-right font-mono">${this.formatCurrency(total, 'U$')}</td>
                <td class="text-right" style="white-space:nowrap;">
                    <button class="btn-icon-action" onclick="App.verDetalhesPedido('${p.id}')" title="Ver detalhes">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                    </button>
                    ${btnImprimir}
                    ${botoesAdmin}
                </td>
            </tr>`;
        }).join('');

        container.innerHTML = html + '</tbody></table>';
    },

    // =========================================================
    //  VER DETALHES
    // =========================================================
    verDetalhesPedido(id) {
        const pedido = this.pedidos.find(p => p.id === id);
        if (!pedido) return;
        const f     = this.fornecedores.find(f => f.id === pedido.fornecedorId);
        const total = pedido.itens.reduce((acc, i) => acc + (i.quantidade * i.precoUnitario), 0);

        let html = `
            <p class="modal-title">Detalhes do Pedido</p>
            <p style="font-size:13px;color:#8a8078;margin-bottom:16px;">
                <strong>Fornecedor:</strong> ${sanitize(f?.nome || 'N/A')} &nbsp;|&nbsp;
                <strong>Data:</strong> ${new Date(pedido.data + 'T00:00:00').toLocaleDateString('pt-BR')}
                ${pedido.criadoPor ? `&nbsp;|&nbsp;<strong>Por:</strong> ${sanitize(pedido.criadoPor)}` : ''}
            </p>
            <table class="report-table"><thead><tr>
                <th>Modelo</th><th class="text-right">Qtd</th><th class="text-right">Recebido</th>
                <th class="text-right">Cancelado</th><th class="text-right">Pendente</th>
                <th class="text-right">Preço Unit. (U$)</th>
            </tr></thead><tbody>`;

        pedido.itens.forEach(item => {
            const cancelado = item.cancelado || 0;
            const pendente  = Math.max(0, item.quantidade - item.recebido - cancelado);
            html += `<tr>
                <td>${sanitize(item.modelo)}</td>
                <td class="text-right">${item.quantidade}</td>
                <td class="text-right">${item.recebido}</td>
                <td class="text-right">${cancelado}</td>
                <td class="text-right" style="color:#a06c20;font-weight:600;">${pendente}</td>
                <td class="text-right font-mono">${this.formatCurrency(item.precoUnitario, 'U$')}</td>
            </tr>`;
        });

        html += `</tbody></table>
            <div style="text-align:right;margin-top:16px;">
                <span style="font-size:13px;color:#8a8078;">Total: </span>
                <strong class="font-mono">${this.formatCurrency(total, 'U$')}</strong>
                ${this.cotacaoDolar ? `<span style="color:#b8b0a2;font-size:12px;margin-left:8px;">≈ ${this.formatCurrency(total * this.cotacaoDolar)}</span>` : ''}
            </div>`;

        document.getElementById('modalDetalhesConteudo').innerHTML = html;
        this.abrirModal('modalDetalhes');
    },

    // =========================================================
    //  EDITAR PEDIDO
    // =========================================================
    abrirModalEditarPedido(id) {
        const pedido = this.pedidos.find(p => p.id === id);
        if (!pedido) return;
        this._editandoPedidoId = id;
        // Clona os itens para edição não-destrutiva (inclui novos)
        this._editItensTemp = pedido.itens.map(i => ({ ...i }));
        this._editItemCounter = Math.max(...pedido.itens.map(i => i.id), 0);
        this._renderModalEditarItens();
        this.abrirModal('modalEditarPedido');
    },

    _renderModalEditarItens() {
        const pedido = this.pedidos.find(p => p.id === this._editandoPedidoId);
        if (!pedido) return;
        const f = this.fornecedores.find(f => f.id === pedido.fornecedorId);

        let html = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
            <p style="font-size:13px;color:#8a8078;margin:0;">
                <strong>${sanitize(f?.nome || 'N/A')}</strong> &nbsp;|&nbsp;
                ${new Date(pedido.data + 'T00:00:00').toLocaleDateString('pt-BR')}
            </p>
            <button type="button" onclick="App._editAdicionarItem()"
                style="display:flex;align-items:center;gap:5px;padding:6px 12px;background:#f0ece4;border:1px solid #d4cdc0;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;color:#1a1a1a;">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                Adicionar Item
            </button>
        </div>
        <table class="report-table" id="editItensTable"><thead><tr>
            <th>Marca</th><th>Modelo</th><th class="text-right">Qtd</th>
            <th class="text-right">Preço (U$)</th><th></th>
        </tr></thead><tbody>`;

        html += this._editItensTemp.map(item => {
            const precoDisplay = item.precoUnitario > 0
                ? Number(item.precoUnitario).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                : '';
            const modelosDaMarca = this.modelos[item.marca] || [];
            const isNovo = !pedido.itens.find(i => i.id === item.id);
            return `<tr data-edit-item-id="${item.id}">
                <td>
                    <select onchange="App._editUpdateItem(${item.id},'marca',this.value)"
                        style="width:100%;padding:4px 6px;border:1px solid #d4cdc0;border-radius:4px;font-size:12px;">
                        <option value="" ${!item.marca?'selected':''} disabled>Marca...</option>
                        ${this.marcas.map(m => `<option value="${sanitize(m)}" ${item.marca===m?'selected':''}>${sanitize(m)}</option>`).join('')}
                    </select>
                </td>
                <td>
                    <input type="text" value="${sanitize(item.modelo)}" placeholder="Modelo"
                        list="edit-modelos-${item.id}"
                        oninput="App._editUpdateItem(${item.id},'modelo',this.value)"
                        style="width:100%;padding:4px 6px;border:1px solid #d4cdc0;border-radius:4px;font-size:12px;">
                    <datalist id="edit-modelos-${item.id}">
                        ${modelosDaMarca.map(m => `<option value="${sanitize(m)}"></option>`).join('')}
                    </datalist>
                </td>
                <td class="text-right">
                    <input type="number" min="${item.recebido||0}" value="${item.quantidade}" id="edit-qtd-${item.id}"
                        oninput="App._editUpdateItem(${item.id},'quantidade',this.value)"
                        style="width:65px;padding:4px 6px;border:1px solid #d4cdc0;border-radius:4px;text-align:right;font-size:12px;">
                </td>
                <td class="text-right">
                    <input type="text" inputmode="decimal" placeholder="ex: 456.07" value="${precoDisplay}" id="edit-preco-${item.id}"
                        oninput="App._editUpdateItem(${item.id},'precoUnitario',this.value)"
                        style="width:95px;padding:4px 6px;border:1px solid #d4cdc0;border-radius:4px;text-align:right;font-size:12px;">
                </td>
                <td>
                    ${isNovo ? `<button type="button" onclick="App._editRemoverItem(${item.id})"
                        style="background:none;border:none;color:#c44;cursor:pointer;font-size:16px;padding:2px 6px;" title="Remover">✕</button>` : ''}
                </td>
            </tr>`;
        }).join('');

        document.getElementById('modalEditarPedidoConteudo').innerHTML = html + '</tbody></table>';
    },

    _editAdicionarItem() {
        this._editItemCounter = (this._editItemCounter || 0) + 1;
        this._editItensTemp.push({
            id: this._editItemCounter + 1000, // offset para não colidir com IDs originais
            marca: '', modelo: '', quantidade: 1, precoUnitario: 0, recebido: 0, cancelado: 0, _novo: true
        });
        this._renderModalEditarItens();
    },

    _editRemoverItem(id) {
        this._editItensTemp = this._editItensTemp.filter(i => i.id !== id);
        this._renderModalEditarItens();
    },

    _editUpdateItem(id, campo, valor) {
        const item = this._editItensTemp.find(i => i.id === id);
        if (!item) return;
        if (campo === 'quantidade') {
            item.quantidade = Math.max(item.recebido || 0, parseInt(valor) || 1);
        } else if (campo === 'precoUnitario') {
            const raw = String(valor).replace(',', '.');
            item.precoUnitario = parseFloat(raw) || 0;
        } else if (campo === 'marca') {
            item.marca = valor;
            item.modelo = '';
            this._renderModalEditarItens();
        } else {
            item[campo] = valor;
        }
    },

    async salvarEdicaoPedido() {
        const pedido = this.pedidos.find(p => p.id === this._editandoPedidoId);
        if (!pedido) return;

        // Valida itens novos
        for (const item of this._editItensTemp) {
            if (item._novo) {
                if (!item.marca || !String(item.modelo).trim()) {
                    this.showToast('Preencha marca e modelo dos novos itens.', 'error'); return;
                }
                if (item.precoUnitario <= 0) {
                    this.showToast('Informe o preço dos novos itens.', 'error'); return;
                }
            }
        }

        // Aplica edições aos itens existentes e adiciona novos
        pedido.itens = this._editItensTemp.map(item => {
            const { _novo, ...dados } = item;
            const raw = String(dados.precoUnitario).replace(',', '.');
            dados.precoUnitario = parseFloat(raw) || dados.precoUnitario;
            return dados;
        });

        await this._salvarDoc('pedidos', pedido);
        this.fecharModal('modalEditarPedido');
        this.showToast('Pedido atualizado com sucesso!');
        this.renderPedidosRecentes();
        this.renderDashboard();
        this.renderRelatoriosSeAtivo();
    },

    // =========================================================
    //  EXCLUIR PEDIDO
    // =========================================================
    solicitarExclusaoPedido(id) {
        this.pedirSenha(() => {
            this.pedirConfirmacao('Apagar Pedido',
                'Tem a certeza que deseja apagar este pedido? O histórico de recepção será perdido.',
                () => this.apagarPedido(id));
        });
    },

    async apagarPedido(id) {
        const pedido = this.pedidos.find(p => p.id === id);
        this.pedidos = this.pedidos.filter(p => p.id !== id);
        if (pedido?._docId) await this._deletarDoc('pedidos', pedido._docId);
        this.showToast('Pedido removido.');
        this.renderRelatoriosSeAtivo();
        this.renderDashboard();
        this.renderPedidosRecentes();
    },

    // =========================================================
    //  RECEPÇÃO DE STOCK
    // =========================================================
    renderRececao() {
        const container        = document.getElementById('rececaoContainer');
        const pedidosPendentes = this.pedidos.filter(p =>
            p.itens.some(i => (i.quantidade - i.recebido - (i.cancelado || 0)) > 0)
        );

        if (pedidosPendentes.length === 0) {
            container.innerHTML = `
                <div class="empty-state" style="text-align:center;padding:52px 20px;">
                    <div style="font-size:32px;margin-bottom:8px;opacity:0.25">📦</div>
                    <p style="color:#b8b0a2;font-size:14px;">Nenhuma encomenda pendente</p>
                </div>`;
            return;
        }

        container.innerHTML = pedidosPendentes.map(pedido => {
            const fornecedor     = this.fornecedores.find(f => f.id === pedido.fornecedorId);
            const itensPendentes = pedido.itens.filter(i => (i.quantidade - i.recebido - (i.cancelado || 0)) > 0);
            const dias           = diasDesdeData(pedido.data);
            const atrasoHtml     = dias >= 7
                ? `<span style="background:#fff0f0;color:#c44;font-size:11px;font-weight:700;padding:2px 7px;border-radius:20px;margin-left:8px;">⚠ ${dias}d atrasado</span>`
                : '';

            return `
                <div class="pedido-block">
                    <div class="pedido-header">
                        <div>
                            <span class="pedido-header-name">${sanitize(fornecedor?.nome || 'N/A')}</span>
                            <span class="pedido-header-date">Data: ${new Date(pedido.data + 'T00:00:00').toLocaleDateString('pt-BR')}</span>
                            ${atrasoHtml}
                        </div>
                    </div>
                    ${itensPendentes.map(item => {
                        const cancelado = item.cancelado || 0;
                        const pendente  = item.quantidade - item.recebido - cancelado;
                        return `
                            <div class="receber-item">
                                <div class="receber-item-info">
                                    <p>${sanitize(item.modelo)}</p>
                                    <p>Pedido: ${item.quantidade} | Recebido: ${item.recebido} |
                                        ${cancelado > 0 ? `Cancelado: ${cancelado} | ` : ''}
                                        <span style="color:#a06c20;font-weight:600;">Pendente: ${pendente}</span>
                                    </p>
                                </div>
                                <div class="receber-actions">
                                    <div class="input-preco-wrapper">
                                        <span class="input-prefix">U$</span>
                                        <input type="text" inputmode="decimal"
                                            id="preco-receber-${pedido.id}-${item.id}"
                                            class="input-receber-preco-v2" placeholder="0.00">
                                    </div>
                                    <input type="number" id="qtd-receber-${pedido.id}-${item.id}"
                                        class="input-receber-qtd" value="${pendente}" min="1" max="${pendente}">
                                    <button class="btn-receber" onclick="App.solicitarRecebimento('${pedido.id}', ${item.id})">Confirmar</button>
                                    ${this.isAdmin() ? `<button class="btn-cancel-item" onclick="App.solicitarCancelamento('${pedido.id}', ${item.id})">Cancelar</button>` : ''}
                                </div>
                            </div>`;
                    }).join('')}
                </div>`;
        }).join('');
    },

    solicitarRecebimento(pedidoId, itemId) {
        const pedido = this.pedidos.find(p => p.id === pedidoId);
        if (!pedido) return;
        const item   = pedido.itens.find(i => i.id === itemId);
        if (!item)   return;

        const input      = document.getElementById(`qtd-receber-${pedidoId}-${itemId}`);
        const inputPreco = document.getElementById(`preco-receber-${pedidoId}-${itemId}`);
        const qtd        = Number(input?.value || 0);
        const cancelado  = item.cancelado || 0;
        const pendente   = item.quantidade - item.recebido - cancelado;

        if (qtd <= 0 || qtd > pendente) { this.showToast('Quantidade inválida.', 'error'); return; }

        const preco     = inputPreco?.value?.trim() ? this.parseDecimal(inputPreco.value) : 0;
        const precoInfo = preco > 0 ? ` — U$ ${preco.toLocaleString('en-US', { minimumFractionDigits: 2 })}/un` : '';

        this.pedirConfirmacao('Confirmar Recebimento',
            `Receber ${qtd} un. de "${item.modelo}"${precoInfo}?`,
            () => this.receberManual(pedidoId, itemId));
    },

    async receberManual(pedidoId, itemId) {
        const pedido = this.pedidos.find(p => p.id === pedidoId);
        if (!pedido) return;
        const item = pedido.itens.find(i => i.id === itemId);
        if (!item)  return;

        const input      = document.getElementById(`qtd-receber-${pedidoId}-${itemId}`);
        const inputPreco = document.getElementById(`preco-receber-${pedidoId}-${itemId}`);
        const qtd        = Number(input.value);
        const pendente   = item.quantidade - item.recebido - (item.cancelado || 0);

        if (qtd <= 0 || qtd > pendente) { this.showToast('Quantidade inválida.', 'error'); return; }

        if (inputPreco?.value?.trim()) {
            const novoPreco = this.parseDecimal(inputPreco.value);
            if (!isNaN(novoPreco) && novoPreco > 0) item.precoReal = novoPreco;
        }

        item.recebido += qtd;
        await this._salvarDoc('pedidos', pedido);
        this.showToast(qtd === pendente ? `✓ ${item.modelo} concluído!` : `Recebido: ${qtd} un. de ${item.modelo}`);
        this.renderRececao();
        this.renderDashboard();
    },

    solicitarCancelamento(pedidoId, itemId) {
        const pedido = this.pedidos.find(p => p.id === pedidoId);
        if (!pedido) return;
        const item = pedido.itens.find(i => i.id === itemId);
        if (!item)  return;

        const pendente = item.quantidade - item.recebido - (item.cancelado || 0);
        this.pedirSenha(() => {
            this.pedirConfirmacao('Cancelar Unidades',
                `Cancelar ${pendente} un. pendente(s) de "${item.modelo}"?`,
                () => this.executarCancelamento(pedidoId, itemId, pendente));
        });
    },

    async executarCancelamento(pedidoId, itemId, qtd) {
        const pedido = this.pedidos.find(p => p.id === pedidoId);
        if (!pedido) return;
        const item = pedido.itens.find(i => i.id === itemId);
        if (!item)  return;

        item.cancelado = (item.cancelado || 0) + qtd;
        await this._salvarDoc('pedidos', pedido);
        this.showToast(`${qtd} un. de "${item.modelo}" cancelada(s).`);
        this.renderRececao();
        this.renderDashboard();
    },

    // =========================================================
    //  PAGAMENTOS
    // =========================================================
    _percentualFornecedor(nome) {
        const n = (nome || '').toLowerCase();
        if (n === 'vera' || n === 'joão' || n === 'joao') return 0.18;
        if (n === 'rogerio' || n === 'rogério') return 0.20;
        return 0;
    },

    calcularDevidoReais(fornecedor, resumo) {
        const percentual      = this._percentualFornecedor(fornecedor.nome);
        const totalDevidoReais = this.cotacaoDolar
            ? resumo.totalComprado * this.cotacaoDolar * (1 + percentual)
            : 0;
        const saldoReais = totalDevidoReais - resumo.totalPago;
        return { totalDevidoReais, saldoReais };
    },

    renderPagamentoSelect() {
        const select = document.getElementById('pagFornecedor');
        if (!select) return;
        const resumos = this.calcularResumo();
        select.innerHTML = this.fornecedores.map(f => {
            const r                          = resumos.find(r => r.id === f.id);
            const { saldoReais }             = this.calcularDevidoReais(f, r || { totalComprado: 0, totalPago: 0 });
            const saldoFmt                   = this.formatCurrency(Math.max(0, saldoReais));
            return `<option value="${f.id}">${sanitize(f.nome)} — Deve ${saldoFmt}</option>`;
        }).join('');
    },

    async registarPagamento(e) {
        e.preventDefault();
        const fornecedorId = document.getElementById('pagFornecedor').value;
        const valor        = this.parseBR(document.getElementById('pagValor').value);
        const data         = document.getElementById('pagData').value;

        if (valor <= 0) { this.showToast('O valor deve ser maior que zero.', 'error'); return; }

        const novoPagamento = {
            id: crypto.randomUUID(),
            fornecedorId, valor, data,
            registadoPor: _currentUser?.email || 'desconhecido'
        };

        this.pagamentos.push(novoPagamento);
        await this._salvarDoc('pagamentos', novoPagamento);
        this.showToast('Pagamento registado com sucesso!');
        document.getElementById('pagValor').value = '';
        this.renderPagamentoSelect();
        this.renderHistoricoPagamentos();
        this.renderDashboard();
    },

    renderHistoricoPagamentos() {
        const container = document.getElementById('historicoPagamentos');
        if (!container) return;

        if (this.pagamentos.length === 0) {
            container.innerHTML = '<p class="empty-text" style="color:#b8b0a2;font-size:13px;">Nenhum pagamento registado.</p>';
            return;
        }

        container.innerHTML = [...this.pagamentos].reverse().map(pag => {
            const fornecedor    = this.fornecedores.find(f => f.id === pag.fornecedorId);
            const dataFormatada = new Date(pag.data + 'T00:00:00').toLocaleDateString('pt-BR');
            return `
                <div class="pagamento-item">
                    <div>
                        <p class="pagamento-item-nome">${sanitize(fornecedor?.nome || 'N/A')}</p>
                        <p class="pagamento-item-data">${dataFormatada}</p>
                    </div>
                    <div style="display:flex;align-items:center;gap:8px;">
                        <span class="pagamento-item-valor">${this.formatCurrency(pag.valor)}</span>
                        <button class="btn-edit-icon" onclick="App.pedirSenha(()=>App.abrirModalEditarPagamento('${pag.id}'))" title="Editar">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                        </button>
                        <button class="btn-delete-icon" onclick="App.solicitarExclusaoPagamento('${pag.id}')" title="Apagar">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                        </button>
                    </div>
                </div>`;
        }).join('');
    },

    abrirModalEditarPagamento(id) {
        const pag = this.pagamentos.find(p => p.id === id);
        if (!pag) return;
        this._editandoPagId = id;

        document.getElementById('modalEditarPagConteudo').innerHTML = `
            <div class="form-group" style="margin-bottom:12px;">
                <label style="font-size:12px;color:#8a8078;font-weight:500;">Fornecedor</label>
                <select id="editPagFornecedor" class="modal-input" style="margin-top:4px;">
                    ${this.fornecedores.map(f => `<option value="${f.id}" ${f.id === pag.fornecedorId ? 'selected' : ''}>${sanitize(f.nome)}</option>`).join('')}
                </select>
            </div>
            <div class="form-group" style="margin-bottom:12px;">
                <label style="font-size:12px;color:#8a8078;font-weight:500;">Valor (R$)</label>
                <input type="number" id="editPagValor" class="modal-input" style="margin-top:4px;" value="${pag.valor}" min="0.01" step="0.01">
            </div>
            <div class="form-group" style="margin-bottom:12px;">
                <label style="font-size:12px;color:#8a8078;font-weight:500;">Data</label>
                <input type="date" id="editPagData" class="modal-input" style="margin-top:4px;" value="${pag.data}">
            </div>`;

        this.abrirModal('modalEditarPag');
    },

    async salvarEdicaoPagamento() {
        const pag = this.pagamentos.find(p => p.id === this._editandoPagId);
        if (!pag) return;

        const fornecedorInput = document.getElementById('editPagFornecedor');
        const valorInput      = document.getElementById('editPagValor');
        const dataInput       = document.getElementById('editPagData');

        if (fornecedorInput) pag.fornecedorId = fornecedorInput.value;
        if (valorInput) { const v = this.parseBR(valorInput.value); if (v > 0) pag.valor = v; }
        if (dataInput?.value) pag.data = dataInput.value;

        await this._salvarDoc('pagamentos', pag);
        this.fecharModal('modalEditarPag');
        this.showToast('Pagamento actualizado com sucesso!');
        this.renderPagamentoSelect();
        this.renderHistoricoPagamentos();
        this.renderDashboard();
    },

    solicitarExclusaoPagamento(id) {
        this.pedirSenha(() => {
            this.pedirConfirmacao('Apagar Pagamento',
                'Tem a certeza? Esta ação afetará o saldo do fornecedor.',
                () => this.apagarPagamento(id));
        });
    },

    async apagarPagamento(id) {
        const pag = this.pagamentos.find(p => p.id === id);
        this.pagamentos = this.pagamentos.filter(p => p.id !== id);
        if (pag?._docId) await this._deletarDoc('pagamentos', pag._docId);
        this.showToast('Pagamento removido.');
        this.renderPagamentoSelect();
        this.renderHistoricoPagamentos();
        this.renderDashboard();
    },

    // =========================================================
    //  EXPORTAR PDF
    // =========================================================
    exportarPDF(id) {
        const pedido     = this.pedidos.find(p => p.id === id);
        if (!pedido) return;
        const fornecedor = this.fornecedores.find(f => f.id === pedido.fornecedorId);
        const total      = pedido.itens.reduce((acc, i) => acc + (i.quantidade * (i.precoReal || i.precoUnitario)), 0);
        const symbol     = pedido.itens.some(i => i.precoReal) ? 'R$' : 'U$';
        const totalReais = (symbol === 'U$' && this.cotacaoDolar) ? total * this.cotacaoDolar : null;

        const element = document.createElement('div');
        element.style.cssText = 'padding:40px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a;';

        element.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:40px;border-bottom:2px solid #1a1a1a;padding-bottom:20px;">
                <div>
                    <h1 style="font-size:24px;font-weight:700;margin:0;letter-spacing:-0.5px;">PEDIDO DE COMPRA</h1>
                    <p style="color:#666;margin:5px 0 0;font-size:14px;">#${sanitize(pedido.id.slice(-6))}</p>
                </div>
                <div style="text-align:right;">
                    <h2 style="font-size:16px;margin:0;font-weight:600;">MIPLACE PRO</h2>
                    <p style="font-size:12px;color:#666;margin:5px 0 0;">Gestão de Fornecedores</p>
                </div>
            </div>
            <div style="margin-bottom:40px;background:#faf9f6;padding:20px;border-radius:8px;">
                <p style="font-size:11px;color:#888;text-transform:uppercase;letter-spacing:1px;margin-bottom:5px;font-weight:600;">Fornecedor</p>
                <h3 style="font-size:18px;margin:0 0 4px;">${sanitize(fornecedor?.nome || 'N/A')}</h3>
                <p style="margin:0;font-size:14px;color:#444;">Data: ${new Date(pedido.data + 'T00:00:00').toLocaleDateString('pt-PT')}</p>
                ${this.cotacaoDolar ? `<p style="margin:4px 0 0;font-size:12px;color:#888;">Câmbio: U$ 1 = R$ ${this.cotacaoDolar.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</p>` : ''}
            </div>
            <table style="width:100%;border-collapse:collapse;margin-bottom:30px;font-size:13px;">
                <thead>
                    <tr style="border-bottom:2px solid #ece7de;">
                        <th style="text-align:left;padding:12px 8px;color:#666;text-transform:uppercase;font-size:11px;">Item / Modelo</th>
                        <th style="text-align:center;padding:12px 8px;color:#666;text-transform:uppercase;font-size:11px;">Qtd</th>
                        <th style="text-align:right;padding:12px 8px;color:#666;text-transform:uppercase;font-size:11px;">Preço Unit. (U$)</th>
                        <th style="text-align:right;padding:12px 8px;color:#666;text-transform:uppercase;font-size:11px;">Total (U$)</th>
                        ${this.cotacaoDolar ? '<th style="text-align:right;padding:12px 8px;color:#666;text-transform:uppercase;font-size:11px;">Total (R$)</th>' : ''}
                    </tr>
                </thead>
                <tbody>
                    ${pedido.itens.map(item => {
                        const precoUSD = item.precoReal || item.precoUnitario;
                        const totalUSD = item.quantidade * precoUSD;
                        const totalBRL = this.cotacaoDolar ? totalUSD * this.cotacaoDolar : null;
                        return `
                        <tr style="border-bottom:1px solid #f3efe8;">
                            <td style="padding:12px 8px;">${sanitize(item.modelo)}</td>
                            <td style="padding:12px 8px;text-align:center;">${item.quantidade}</td>
                            <td style="padding:12px 8px;text-align:right;">${this.formatCurrency(precoUSD, 'U$')}</td>
                            <td style="padding:12px 8px;text-align:right;font-weight:600;">${this.formatCurrency(totalUSD, 'U$')}</td>
                            ${totalBRL !== null ? `<td style="padding:12px 8px;text-align:right;color:#666;">${this.formatCurrency(totalBRL)}</td>` : ''}
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
            <div style="text-align:right;margin-top:30px;border-top:2px solid #1a1a1a;padding-top:20px;">
                <p style="font-size:12px;color:#666;text-transform:uppercase;letter-spacing:1px;margin-bottom:5px;">Valor Total</p>
                <h2 style="font-size:28px;margin:0;color:#1a1a1a;letter-spacing:-1px;">${this.formatCurrency(total, symbol)}</h2>
                ${totalReais ? `<p style="font-size:16px;color:#666;margin:6px 0 0;">≈ ${this.formatCurrency(totalReais)}</p>` : ''}
            </div>`;

        html2pdf().set({
            margin: 0,
            filename: `Pedido_${fornecedor?.nome}_${pedido.data}.pdf`,
            image: { type: 'jpeg', quality: 0.98 },
            html2canvas: { scale: 2, useCORS: true },
            jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
        }).from(element).save().then(() => this.showToast('PDF gerado com sucesso!'));
    },

    // =========================================================
    //  EXPORTAR CSV
    // =========================================================
    exportarCSV() {
        let pedidosFiltrados = [...this.pedidos];
        if (this._filtroFornecedor) pedidosFiltrados = pedidosFiltrados.filter(p => p.fornecedorId === this._filtroFornecedor);
        if (this._filtroDataInicio) pedidosFiltrados = pedidosFiltrados.filter(p => p.data >= this._filtroDataInicio);
        if (this._filtroDataFim)    pedidosFiltrados = pedidosFiltrados.filter(p => p.data <= this._filtroDataFim);
        pedidosFiltrados.sort((a, b) => new Date(b.data) - new Date(a.data));

        const linhas = [[
            'Data','Fornecedor','Modelo','Marca',
            'Qtd Pedida','Qtd Recebida','Qtd Cancelada','Qtd Pendente',
            'Preço Unit. U$','Total U$','Preço Real R$','Total R$','Status','Criado Por'
        ]];

        pedidosFiltrados.forEach(pedido => {
            const fornecedor     = this.fornecedores.find(f => f.id === pedido.fornecedorId);
            const totalItens     = pedido.itens.reduce((acc, i) => acc + i.quantidade, 0);
            const totalRecebido  = pedido.itens.reduce((acc, i) => acc + i.recebido, 0);
            const totalCancelado = pedido.itens.reduce((acc, i) => acc + (i.cancelado || 0), 0);
            const isCompleto     = (totalRecebido + totalCancelado) >= totalItens;

            pedido.itens.forEach(item => {
                const cancelado = item.cancelado || 0;
                const pendente  = Math.max(0, item.quantidade - item.recebido - cancelado);
                linhas.push([
                    pedido.data,
                    fornecedor?.nome || 'N/A',
                    item.modelo, item.marca,
                    item.quantidade, item.recebido, cancelado, pendente,
                    item.precoUnitario.toFixed(2),
                    (item.quantidade * item.precoUnitario).toFixed(2),
                    item.precoReal ? item.precoReal.toFixed(2) : '',
                    item.precoReal ? (item.quantidade * item.precoReal).toFixed(2) : '',
                    isCompleto ? 'Concluído' : 'Pendente',
                    pedido.criadoPor || ''
                ]);
            });
        });

        const csv  = linhas.map(row => row.map(c => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
        const BOM  = '\uFEFF';
        const blob = new Blob([BOM + csv], { type: 'text/csv;charset=utf-8;' });
        const url  = URL.createObjectURL(blob);
        const a    = document.createElement('a');
        a.href = url;
        a.download = `Relatorio_MIPLACE_${new Date().toISOString().split('T')[0]}.csv`;
        a.click();
        URL.revokeObjectURL(url);
        this.showToast('CSV exportado! Abra no Excel.');
    },

    // =========================================================
    //  RELATÓRIOS
    // =========================================================
    renderRelatoriosSeAtivo() {
        const section = document.getElementById('tab-relatorios');
        if (section?.classList.contains('active')) this.renderRelatorios();
    },

    renderRelatorios() {
        const container = document.getElementById('relatoriosContainer');
        if (!container) return;

        if (!document.getElementById('filtrosRelatorio')) {
            const filtros = document.createElement('div');
            filtros.id = 'filtrosRelatorio';
            filtros.style.cssText = 'display:flex;gap:12px;margin-bottom:20px;flex-wrap:wrap;align-items:flex-end;';
            filtros.innerHTML = `
                <div style="display:flex;flex-direction:column;gap:4px;">
                    <label style="font-size:11px;color:#8a8078;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;">Fornecedor</label>
                    <select id="filtroFornecedor" onchange="App._filtroFornecedor=this.value;App.renderRelatorios();"
                        style="padding:7px 10px;border:1px solid #e8e1d5;border-radius:6px;background:#faf9f6;font-size:0.82rem;color:#1a1a1a;outline:none;">
                        <option value="">Todos</option>
                        ${this.fornecedores.map(f => `<option value="${f.id}">${sanitize(f.nome)}</option>`).join('')}
                    </select>
                </div>
                <div style="display:flex;flex-direction:column;gap:4px;">
                    <label style="font-size:11px;color:#8a8078;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;">Data Início</label>
                    <input type="date" id="filtroDataInicio" onchange="App._filtroDataInicio=this.value;App.renderRelatorios();"
                        style="padding:7px 10px;border:1px solid #e8e1d5;border-radius:6px;background:#faf9f6;font-size:0.82rem;color:#1a1a1a;outline:none;">
                </div>
                <div style="display:flex;flex-direction:column;gap:4px;">
                    <label style="font-size:11px;color:#8a8078;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;">Data Fim</label>
                    <input type="date" id="filtroDataFim" onchange="App._filtroDataFim=this.value;App.renderRelatorios();"
                        style="padding:7px 10px;border:1px solid #e8e1d5;border-radius:6px;background:#faf9f6;font-size:0.82rem;color:#1a1a1a;outline:none;">
                </div>
                <button onclick="App._filtroFornecedor='';App._filtroDataInicio='';App._filtroDataFim='';['filtroFornecedor','filtroDataInicio','filtroDataFim'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});App.renderRelatorios();"
                    style="padding:7px 14px;background:transparent;border:1px solid #d4cdc0;border-radius:6px;font-size:0.75rem;font-weight:600;cursor:pointer;color:#8a8078;white-space:nowrap;">
                    Limpar filtros
                </button>
                <button onclick="App.exportarCSV()"
                    style="padding:7px 14px;background:#1a1a1a;color:#fff;border:none;border-radius:6px;font-size:0.75rem;font-weight:600;cursor:pointer;white-space:nowrap;display:flex;align-items:center;gap:6px;">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                    Exportar CSV
                </button>
            `;
            container.parentNode.insertBefore(filtros, container);
        }

        let pedidosFiltrados = [...this.pedidos];
        if (this._filtroFornecedor) pedidosFiltrados = pedidosFiltrados.filter(p => p.fornecedorId === this._filtroFornecedor);
        if (this._filtroDataInicio) pedidosFiltrados = pedidosFiltrados.filter(p => p.data >= this._filtroDataInicio);
        if (this._filtroDataFim)    pedidosFiltrados = pedidosFiltrados.filter(p => p.data <= this._filtroDataFim);
        pedidosFiltrados.sort((a, b) => new Date(b.data) - new Date(a.data));

        if (pedidosFiltrados.length === 0) {
            container.innerHTML = '<p class="empty-text" style="text-align:center;padding:20px;">Nenhum pedido encontrado para os filtros selecionados.</p>';
            return;
        }

        let html = `<table class="report-table"><thead><tr>
            <th>Data</th><th>Fornecedor</th><th>Itens</th>
            <th class="text-right">Valor (U$)</th><th class="text-right">Em R$</th>
            <th class="text-right">A Pagar (R$)</th>
            <th class="text-right">Status</th><th class="text-right">Ações</th>
        </tr></thead><tbody>`;

        let somaAPagar = 0;
        let somaEmReais = 0;

        html += pedidosFiltrados.map((pedido, index) => {
            const fornecedor     = this.fornecedores.find(f => f.id === pedido.fornecedorId);
            const totalValor     = pedido.itens.reduce((acc, i) => acc + ((i.quantidade - (i.cancelado || 0)) * (i.precoReal || i.precoUnitario)), 0);
            const symbol         = 'U$'; // precoReal sempre em dólar
            const totalItens     = pedido.itens.reduce((acc, i) => acc + i.quantidade, 0);
            const totalRecebido  = pedido.itens.reduce((acc, i) => acc + i.recebido, 0);
            const totalCancelado = pedido.itens.reduce((acc, i) => acc + (i.cancelado || 0), 0);
            const isCompleto     = (totalRecebido + totalCancelado) >= totalItens;
            const emReais        = (symbol === 'U$' && this.cotacaoDolar)
                ? this.formatCurrency(totalValor * this.cotacaoDolar)
                : '—';

            // Valor a pagar = percentual sobre o valor em R$ conforme fornecedor
            const nomeFornecedor = (fornecedor?.nome || '').toLowerCase();
            let percentualAPagar = 0;
            if (nomeFornecedor === 'vera' || nomeFornecedor === 'joão' || nomeFornecedor === 'joao') {
                percentualAPagar = 0.18;
            } else if (nomeFornecedor === 'rogerio' || nomeFornecedor === 'rogério') {
                percentualAPagar = 0.20;
            }
            const valorEmReaisRaw = (symbol === 'U$' && this.cotacaoDolar)
                ? totalValor * this.cotacaoDolar
                : (symbol === 'R$' ? totalValor : 0);
            const totalAPagar = percentualAPagar > 0 && valorEmReaisRaw > 0
                ? valorEmReaisRaw * percentualAPagar
                : 0;
            const aPagarFmt = totalAPagar > 0 ? this.formatCurrency(totalAPagar) : '—';

            somaAPagar += totalAPagar;
            somaEmReais += valorEmReaisRaw;

            const botoesAdmin = this.isAdmin() ? `
                <button class="btn-delete-icon" onclick="App.solicitarExclusaoPedido('${pedido.id}')" title="Apagar">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                </button>` : '';

            return `<tr class="animate-entry" style="animation-delay:${index * 40}ms">
                <td style="color:#8a8078;">${new Date(pedido.data + 'T00:00:00').toLocaleDateString('pt-BR')}</td>
                <td style="font-weight:600;">${sanitize(fornecedor?.nome || 'Desconhecido')}</td>
                <td>${pedido.itens.length} modelo(s) <span style="color:#b8b0a2;font-size:0.75em">(${totalItens} un.)</span></td>
                <td class="text-right font-mono" style="font-weight:600;">${this.formatCurrency(totalValor, symbol)}</td>
                <td class="text-right font-mono" style="color:#8a8078;font-size:0.8rem;">${emReais}</td>
                <td class="text-right font-mono" style="color:#2d8a4e;font-weight:600;font-size:0.85rem;">${aPagarFmt}</td>
                <td class="text-right"><span class="status-badge ${isCompleto ? 'completed' : 'pending'}">${isCompleto ? 'Concluído' : 'Pendente'}</span></td>
                <td class="text-right">
                    <button class="btn-pdf-icon" onclick="App.verDetalhesPedido('${pedido.id}')" title="Ver detalhes" style="margin-right:4px;">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                    </button>
                    <button class="btn-pdf-icon" onclick="App.exportarPDF('${pedido.id}')" title="Baixar PDF" style="margin-right:4px;">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                    </button>
                    ${botoesAdmin}
                </td>
            </tr>`;
        }).join('');

        const totalGeral = somaEmReais + somaAPagar;
        const totalRow = `<tr style="border-top:2px solid #ece7de;background:#faf9f6;">
            <td colspan="5" style="font-weight:700;font-size:0.85rem;color:#1a1a1a;padding:10px 8px;">Total a Pagar</td>
            <td class="text-right font-mono" style="color:#2d8a4e;font-weight:700;font-size:0.95rem;">${totalGeral > 0 ? this.formatCurrency(totalGeral) : '—'}</td>
            <td colspan="2"></td>
        </tr>`;

        container.innerHTML = html + totalRow + '</tbody></table>';
    }
};

// ===== INICIAR =====
document.addEventListener('DOMContentLoaded', async () => await App.init());