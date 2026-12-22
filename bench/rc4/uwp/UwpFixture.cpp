// Dedicated UWP fixture. The OS creates, owns and hosts all CoreWindows.
#include <windows.h>
#include <winrt/Windows.ApplicationModel.Core.h>
#include <winrt/Windows.ApplicationModel.Activation.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Storage.h>
#include <winrt/Windows.System.Threading.h>
#include <winrt/Windows.UI.Core.h>
#include <winrt/Windows.UI.ViewManagement.h>
#include <chrono>
#include <string>

using namespace winrt;
using namespace Windows::ApplicationModel::Core;
using namespace Windows::UI::Core;
using namespace Windows::UI::ViewManagement;
using Windows::System::Threading::ThreadPoolTimer;
using namespace std::chrono_literals;

// Append-only, per-thread lifecycle events in this package’s own LocalState.
static void Record(char const* phase)
{
    auto path = std::wstring(Windows::Storage::ApplicationData::Current().LocalFolder().Path()) +
        L"\\view-" + std::to_wstring(GetCurrentThreadId()) + L".log";
    handle file{ CreateFile2(path.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ, OPEN_ALWAYS, nullptr) };
    check_bool(static_cast<bool>(file));
    FILETIME time{};
    GetSystemTimePreciseAsFileTime(&time);
    auto tick = (uint64_t(time.dwHighDateTime) << 32) | time.dwLowDateTime;
    auto event = std::to_string(tick) + " " + std::to_string(GetCurrentProcessId()) + " " +
        std::to_string(GetCurrentThreadId()) + " " + phase + "\n";
    DWORD count{};
    check_bool(WriteFile(file.get(), event.data(), static_cast<DWORD>(event.size()), &count, nullptr));
    check_bool(count == event.size());
}

struct View : implements<View, IFrameworkView>
{
    bool primary{};
    CoreWindow window{ nullptr };
    ThreadPoolTimer finish{ nullptr }, create{ nullptr }, show{ nullptr };

    void Initialize(CoreApplicationView const& view)
    {
        primary = view.IsMain();
        if (primary) view.Activated([](auto const&, auto const&) {
            CoreWindow::GetForCurrentThread().Activate();
            Record("activated");
        });
    }

    void SetWindow(CoreWindow const& value)
    {
        window = value;
        Record(primary ? "main-window" : "second-window");
        window.VisibilityChanged([](auto const&, VisibilityChangedEventArgs const& e) {
            Record(e.Visible() ? "visible" : "hidden");
        });
        window.Closed([](auto const&, auto const&) { Record("closed"); });
    }

    void Load(hstring const&) {}
    void Uninitialize() {}

    void Run()
    {
        auto ui = window.Dispatcher();
        if (primary)
        {
            finish = ThreadPoolTimer::CreateTimer([](auto const&) { CoreApplication::Exit(); }, 90s);
            create = ThreadPoolTimer::CreateTimer([ui](auto const&) {
                ui.RunAsync(CoreDispatcherPriority::Normal, [] {
                    Record("create-view");
                    CoreApplication::CreateNewView();
                });
            }, 30s);
        }
        else
        {
            window.Activate();
            Record("second-activated");
            auto view = ApplicationView::GetForCurrentView();
            view.Title(L"Secondary");
            // No native visibility or parenting tricks. A hidden/unobservable view is insufficient.
            auto mainUI = CoreApplication::MainView().Dispatcher();
            show = ThreadPoolTimer::CreateTimer([mainUI, id = view.Id()](auto const&) {
                mainUI.RunAsync(CoreDispatcherPriority::Normal, [id] {
                    Record("request-host");
                    ApplicationViewSwitcher::TryShowAsStandaloneAsync(id).Completed([](auto const& op, auto status) {
                        bool shown = status == Windows::Foundation::AsyncStatus::Completed && op.GetResults();
                        Record(shown ? "hosted" : "not-hosted");
                    });
                });
            }, 15s);
        }
        ui.ProcessEvents(CoreProcessEventsOption::ProcessUntilQuit);
    }
};

struct Source : implements<Source, IFrameworkViewSource>
{
    IFrameworkView CreateView() { return make<View>(); }
};

int __stdcall wWinMain(HINSTANCE, HINSTANCE, PWSTR, int)
{
    init_apartment(apartment_type::multi_threaded);
    CoreApplication::Run(make<Source>());
    return 0;
}
