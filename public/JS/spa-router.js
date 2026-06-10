/**
 * SPA Router
 * Intercepta navegación entre index.html y programas.html para no cortar el audio.
 */

document.addEventListener('click', async (e) => {
    // Buscar si el clic fue en un enlace (<a>)
    const link = e.target.closest('a');
    if (!link) return;

    const href = link.getAttribute('href');
    if (!href || href.startsWith('http') || href.startsWith('#') || href.startsWith('mailto:')) return;

    // Solo interceptar navegación a páginas principales
    if (href === 'index.html' || href === 'programas.html' || href === './' || href === '/') {
        e.preventDefault();
        await navigateTo(href);
    }
});

window.addEventListener('popstate', async () => {
    await navigateTo(location.pathname.split('/').pop() || 'index.html', false);
});

async function navigateTo(url, push = true) {
    try {
        const targetViewId = url.includes('programas.html') ? 'view-programas' : 'view-index';
        const currentViewId = targetViewId === 'view-programas' ? 'view-index' : 'view-programas';
        
        let targetView = document.getElementById(targetViewId);
        const currentView = document.getElementById(currentViewId);
        
        if (!targetView) {
            // Necesitamos hacer fetch la primera vez
            const response = await fetch(url);
            if (!response.ok) throw new Error('Error al cargar la página');
            
            const html = await response.text();
            const parser = new DOMParser();
            const doc = parser.parseFromString(html, 'text/html');
            
            const fetchedContent = doc.getElementById(targetViewId);
            if (fetchedContent) {
                targetView = document.createElement('div');
                targetView.id = targetViewId;
                targetView.innerHTML = fetchedContent.innerHTML;
                targetView.className = fetchedContent.className || '';
                
                // Si la página nueva tiene scripts que no tenemos, los ejecutamos
                const scripts = doc.querySelectorAll('script[src]');
                scripts.forEach(script => {
                    if (!document.querySelector(`script[src="${script.getAttribute('src')}"]`)) {
                        const newScript = document.createElement('script');
                        newScript.src = script.getAttribute('src');
                        if (script.type) newScript.type = script.type;
                        document.body.appendChild(newScript);
                    }
                });
                
                // Insertar el nuevo view al lado del actual
                if (currentView) {
                    currentView.parentNode.insertBefore(targetView, currentView.nextSibling);
                } else {
                    document.body.appendChild(targetView);
                }
                
                document.title = doc.title;
                document.body.className = doc.body.className;
            } else {
                window.location.href = url;
                return;
            }
        }
        
        // Hacer el swap visual
        if (currentView) currentView.style.display = 'none';
        if (targetView) targetView.style.display = ''; // Restaurar display original
        
        if (push) {
            history.pushState({ targetViewId }, '', url);
        }
        
        // Avisar a los scripts
        window.dispatchEvent(new CustomEvent('spa:page-loaded', { detail: { url } }));
        
    } catch (err) {
        console.error('SPA Error:', err);
        window.location.href = url;
    }
}

window.addEventListener('popstate', async (e) => {
    const url = location.pathname.split('/').pop() || 'index.html';
    await navigateTo(url, false);
});
